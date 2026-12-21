# Spreadsheet Intelligence: implementation report

Status as of 2026-12-21, branch `claude/jolly-carson-yfo8i5`.

**Stack.** SI was scaffolded with `npm create feltkit@latest` (FeltKit 0.6.11, saaskit starter, with the starter
product removed). Generated applications run on `@appport/appboundry` 1.18.0 and FeltDB 0.27.0. Every API used
here was read from the installed packages' type definitions and documentation, or found by running them. None is
assumed.

**Evidence base.** One fixture workbook, `fixtures/order-tracker.xlsx`. It is built by `fixtures/build_order_tracker.py`
and recalculated by LibreOffice. It has five sheets, including a hidden settings sheet with a named range.
- Formula features: cross-sheet VLOOKUP, SUMIF and SUMIFS, IFERROR, ROUND, and TODAY.
- Structure: data validation, conditional formatting, merged cells.
- Seeded problems: a typed-over calculated cell, a duplicate order ID, an orphan customer reference, a number
  stored as text, a blank status, and a hard-coded threshold that duplicates a setting.

**Second evidence base: the evaluation corpus** (`corpus/`, `docs/evaluation/`). Five synthetic business workbooks
were built to look like real ones after years of use:
- job costing;
- inventory and purchasing;
- recurring-service scheduling;
- sales commission;
- accounts receivable with payments.

Each has an answer key written from its design. They contain tables and structured references, XLOOKUP,
INDEX/MATCH, SUMPRODUCT, OFFSET and INDIRECT, array formulas, hidden content, and the usual mess. They are not
customer workbooks: they measure these constructions, not a success rate on real files.

All figures below come from runs in this session.

## Latest: generalized reconstruction, application lifecycle, hosted deployment status

### Status, kept apart

| Requirement | Implemented | Tested | Deployed | Verified at runtime |
|---|---|---|---|---|
| Shape matrix (16 invented layouts) | yes | `scripts/shape-matrix.ts`: 16/16 read as expected | 14 buildable shapes, **local** AppBoundry runtime | each with 0 differences; 2 negatives refused |
| Insufficient evidence | yes | engine test, plus 2 negative shapes | n/a (refused, nothing built) | n/a |
| Fork (B) | yes, an SI-level fork | lifecycle walk | **local** | own URL, own data, cross-app session refused (401), original unchanged |
| Change through the change form (C) | yes | lifecycle walk | **local** | v2 live, data kept |
| Change described in plain words (D, E) | yes | walk + `scripts/evaluate-change.ts` (real model) + unit test on recorded model output | **local** | mileage: totals 60 / 42 approved, hours unchanged at 37.5; task field added; 13 verified, 0 differences |
| Refusals (vague, stale, destructive, invalid ops, failed verification) | yes | walk + engine and e2e tests | n/a | stale proposal refused; original A still v1, same digest |
| **Hosted AppBoundry deployment** | **no** | **no** | **no** | **no** |
| **Public reachability** | **no** | **no** | **no** | **no** |

**Hosted AppBoundry was not done.** Every deployment in this report runs on the real AppBoundry runtime on this
machine. Its exact prerequisites are in [docs/APPBOUNDRY-HOSTING.md](docs/APPBOUNDRY-HOSTING.md), each owned by the
AppBoundry platform owner:
1. an organization deploy token (requested in this session, declined);
2. customer execution opened on the portal. Production answers `NO_EXECUTION_CAPACITY` until an operator pins a
   verified runtime and registers an execution host;
3. routing (`address: null` today);
4. the forkability branch deployed, so the portal can record forks.

SI's deploy step is not wired to `feltkit deploy --target appboundry`. Wiring it could only be tested against a
stand-in portal, and that would prove the client, not AppBoundry.

### What was built

- **Generalized reconstruction** ([docs/WORKBOOK-SHAPES.md](docs/WORKBOOK-SHAPES.md)). New general rules, none of
  them tied to one file:
  - repeated forms, one per sheet or stacked down one sheet, read as copies of one document type;
  - insufficient evidence blocks approval;
  - constant formulas read as values;
  - a range along one row read as that row's own fields;
  - days or months laid across columns reported and turned into a question, not silently reshaped;
  - label/value lists flagged as ambiguous (records or settings?).
- **Lifecycle** ([docs/LIFECYCLE.md](docs/LIFECYCLE.md)): A original → B fork → C change form → D described change
  (mileage with Pending → Approved) → E second described change, each one a new specification version with its own
  explicit approval, build, tests, migration rehearsal and verification.
- **Described changes.** The model only interprets: it gives proposed operations, questions and what it cannot do.
  Deterministic code does the rest:
  - applies the operations to a trial copy and refuses invalid ones;
  - writes the change set shown to the person;
  - refuses stale and incomplete proposals.
  Nothing reaches the live app without an approved version. The proposal is stored in `change_proposals` with its
  model receipt.
  - New operations: `addEntity`, `addTotal`, `addWorkflow`.
  - The model call goes through FeltKit (`ctx.model.generate`), not a separate client.

### Defects found by the end-to-end runs, and fixed

- **Agent permission.** Describing a change failed with "Missing permission: feltkit.agent.write". The roles now
  carry it, and the walk check that had passed on that failure was tightened.
- **False claim.** The specification promised "live updates" that the generated app did not have. Generated apps
  now refresh on focus, on navigation and every 10 seconds while visible, and the claim says exactly that. The walk
  checks that an app opened earlier shows a new field without a reload.

### Regression (this round)

- `npm test`: 30/30.
- Shape matrix: 16/16.
- Corpus: one change, an improvement. The row-range rule now models sales-commission's Total Payable
  (calculations 21/40 → 22/40), and its seeded hand-typed override is found (0/2 → 1/2). The other four
  workbooks are unchanged apart from build hashes. All five still pass verification.
- Lifecycle walk: 27/27 in Chromium, no page errors.
- `scripts/change-smoke.ts`: passes.
- `tsc`: clean.

Screenshots are in `docs/screenshots/lifecycle/`.

### Not proven

- **The reporter's own timesheet.** It is not available here, and SI does not claim compatibility with it. To test
  it, send the file, or a copy with names replaced; changing any layout would defeat the test. Days laid across
  columns are now handled as a grid with row totals, and the layout is put as a question.
- **AppBoundry-level forks** (fork grants and lineage on the portal) live on an unmerged branch.
- **Role per state** ("only managers approve mileage"), described reports, and removing or renaming fields: no
  operation exists for these. The model says so, and SI does not approximate them.
- **Isolation between customers.** Each generated application has its own process, state and sessions, and SI
  scopes projects to an organization. Neither has been reviewed as a hosted multi-tenant service, and a local
  process is not a security boundary for running untrusted generated code on shared hosts.

## Earlier: forms (timesheets), sidebar, no empty projects

Reported from a real run: a simple timesheet became a "table" of its label rows (a person's name taken as a column
header), hours could not be entered, nothing could be submitted, and long project names overhung the sidebar.

- **Forms are read as documents.** Rows whose first cell is a "Label:" (value beside it, or typed after the colon) are
  never a table header once a sheet has two of them; they become the fields of one document. A grid on the same sheet
  becomes its lines, each tied to the document; a totals row under the grid becomes the document's total, summed over
  its own lines only; "Signature"/"Approval" lines become a Draft → Submitted → Approved lifecycle (INFERRED, medium
  confidence; a filled-in signature migrates as that step). The document has no number of its own, so it gets a
  Reference; the workbook's copy is named after the file, and that is asked as a minor question.
- **Sparse first rows no longer hide a grid** (a timesheet's Sunday has a day and a date, no hours): the fullest of the
  next three rows decides.
- **Generated apps:** a record always shows its lines, with "Add <line>" opening the form already tied to it and
  returning to it on save.
- **SI:** sidebar names truncate with the full name on hover; badges never overhang. A file upload or Google import
  creates its project in the same transaction, so a refused upload leaves no empty project.

Evidence: `npm test` 25/25 (new: form engine test, upload-creates-project test); corpus evaluation results identical
to before (timings aside); `fixtures/timesheet.xlsx` (synthetic, invented names) through the factory: 5/5 behaviour
tests, 11 values verified, 0 differences; `scripts/timesheet-walk.mjs` 11/11 in Chromium against the deployed app
(total 37.5 → 40 after adding 2.5 h, submitted, approved, a new week totals only its own lines);
`scripts/form-walk.mjs` 4/4 in SI (sidebar has nothing past its edge, .xls refused with its reason, timesheet live);
`scripts/ui-walk.mjs` WALK OK. Screenshots: `docs/screenshots/timesheet/`.

Not proven: the reporter's own timesheet (not available here; its layout was inferred from screenshots). Days laid
across columns (Mon … Sun as headers over one row of hours) are read as a one-line grid, not as seven days.

## Earlier: Google Sheets

Details, evidence and limits are in `docs/GOOGLE-SHEETS.md`; the screens are in `docs/screenshots/google/`.

- **Implemented:**
  - Paste a Google Sheets link on the new-project or Upload screen. SI takes only the spreadsheet ID and fetches its
    .xlsx export through FeltKit's egress-checked `ctx.fetch`. It accepts only real .xlsx bytes, stores them
    unchanged with their source, and inspects them like an upload.
  - A refused link leaves no project behind. An imported project is named after the sheet.
  - Downloaded Google .xlsx files upload as before.
- **Google's export format:**
  - Formulas Excel lacks are unwrapped from `IFERROR(__xludf.DUMMYFUNCTION(…), value)`, so SI shows and checks
    Google's own formula and never "proves" a cell through IFERROR's fallback.
  - Spilled cells are marked as results.
  - One question per Google formula column. Verification and the Deployment screen say which values were brought
    over without recalculation.
- **A general correctness fix:** formula translation refused nothing, so a function the generated app cannot compute
  could become a rule. It is now refused. The corpus results are identical before and after.
- **Tested:**
  - `npm test` 24/24 (new: link parsing; the import action against a local replay of Google's recorded answers;
    Google export format).
  - Factory run on `fixtures/google-orders.xlsx`: 5/5 behaviour tests, deployed, 6 orders migrated, verification
    passed. Each Google formula is reported unverified, with the reason.
  - Browser: `scripts/google-walk.mjs` 11/11 checks, no page errors, including a file Google itself exported. The
    existing `ui-walk.mjs` journey still passes.
- **Not proven:**
  - SI's server reaching Google directly: `ctx.fetch` ignores proxies, and this environment has only a proxy. The
    Google side was proven with `curl` through the proxy.
  - Google's answer for an unshared sheet (none available).
  - A real Google export containing Google-only functions: the fixture follows the third-party-documented format.
- **Missing:**
  - Private sheets by link: this needs per-person Google OAuth, which FeltKit has as a reference implementation, plus a
    Google OAuth client.
  - Keeping in step with later edits to the sheet.
  - Evaluating Google-only functions (QUERY, FILTER, REGEXMATCH, …).

## This round: the generated application, and validation on business workbooks

- **Generated application** (`factory/templates/`).
  - **What the user sees:**
    - The home page shows what needs attention, the pipeline and figures at a glance.
    - Lists have search and status filters.
    - Records show "Move to the next step", and calculated values with "How is this worked out?" behind a toggle.
    - Reports, settings, history, empty and error states, and a phone layout.
  - **How it is built:** everything is driven by the specification, with no fixture terms.
  - **Build gate:** the generated project is now type-checked before it is built.
  - **Browser check:** `scripts/app-walk.mjs` ran 27 checks with 27 passing and no page errors. It also confirmed that
    an upgrade keeps the data. Screenshots are in `docs/screenshots/app/`.
- **Corpus results.** At the baseline, none of the five workbooks got past the generated application's build or
  tests. Now all five run the whole path:
  - generate, type-check, build;
  - behaviour tests (5/5 each);
  - deploy on a local AppBoundry host;
  - migrate and verify.

  All five pass verification. Every difference carries a stated reason: "difference requiring customer review" or
  "change under the default decisions".
- **Measured against the baseline:**

  | Measure | Baseline | Now |
  |---|---|---|
  | Formulas proven equal to the saved value | 1,555 of 2,334 | 2,039 of 2,334 |
  | Cells checked that agree | — | 2,039 of 2,101 checked. The other 62 are `XLOOKUP` cells that LibreOffice saved as `#NAME?` |
  | Date-dependent cells that agree as of the file's save date | — | 233 of 233 |
  | Calculations modelled and proven | 41 of 170 | 113 of 170 |
  | Data issues surfaced | 27 of 62 | 44 of 62 |

  Entities (16 of 22) and most other areas did not change. Relationships went from 10 to 12 of 20. See
  `docs/evaluation/compatibility-matrix.md`.
- **Engine and generator fixes found by the corpus.** All are general rules, each tested on a workbook built in the
  tests:
  - **New formula support:**
    - structured table references;
    - array semantics (SUMPRODUCT over conditions used to compute 0 silently);
    - INDIRECT, OFFSET, ROW and COLUMN;
    - 16 more functions;
    - checking date-dependent cells as of the save date.
  - **Reading the workbook's structure:**
    - totals rows are not records;
    - summary grids are reports;
    - a repeated "ID" column is a reference, not an identifier;
    - XLOOKUP and INDEX/MATCH translate into lookups.
  - **Data issues:**
    - duplicate rows;
    - dates and numbers stored as text (including "7,001.50");
    - one value typed several ways.
  - **Generator:**
    - platform-reserved collection names;
    - numeric identifiers in tests;
    - workflow defaults;
    - all-numeric records type-checking.
  - **Migration:**
    - converts text numbers and unambiguous text dates;
    - leaves unreadable ones blank, with a flag;
    - marks every value computed from a converted input "difference requiring customer review", instead of blocking.
- **AI and EVE:** see `docs/AI-ASSESSMENT.md`. No model is in the product path. One bounded experiment ran on the
  synthetic corpus with `claude-opus-5-5`: turning SI's open questions into an owner interview, with a deterministic
  check (`assist/`, `scripts/evaluate-assist.ts`).
  - The model cut 151 questions to 61. A plain deterministic grouping gives 35.
  - The check rejected 1 ungrounded question.
  - Reading the output by hand found one wrong default the check could not see. That line is now written from SI's
    state, not by the model.
  - The interview is not wired into SI.
- **Production readiness:** see `docs/PRODUCTION-READINESS.md`. A generation interrupted mid-run (no progress for 30
  minutes) no longer blocks the project.

---

## Proven end-to-end (real runtime, nothing mocked)

`tests/e2e.test.ts` drives SI through its own functions in a real (temporary) FeltDB. Generated applications are
started with the real `appboundry` binary in the **production** environment. Their state is local FeltDB on this
host.

1. **Upload and analysis.** The workbook is uploaded and inspected by the durable job, and evidence, findings and
   questions are recorded.
2. **Approval.** Critical questions are answered and version 1 is approved by its digest.
3. **Generation of version 1 by SI's own `generations:run` action:**
   - 21 files are generated.
   - `feltkit build --target appboundry` produces the artifact.
   - The 5 generated behaviour tests pass against that artifact.
   - AppBoundry is bootstrapped and the application is started.
   - 5 customers, 4 products and 14 orders are migrated through the application's own import function.
   - The application is verified.
4. **Runtime evidence.** It is AppBoundry's own `admin status`, recorded with the deployment:
   - `state.environment = production`
   - `identity.devSignIn = false`
   - the running `artifact.moduleSha256` equals the module that was built and tested
5. **Verification of the running application:**
   - **118 verified.** Every migrated calculated value, plus the 13 report figures, equals the workbook's cached
     value. Every calculated value also equals what SI's engine computes from the application's own current data.
   - **14 partial.** These values depend on `TODAY()`.
   - **5 approved-change.** The typed-over cell and accepted proposals.
   - **1 unverified.** Roles are an approved assumption; a workbook has no users to verify them against.
   - **0 differences.**
6. **Change and upgrade.** A change request (add a field) creates version 2. It is approved separately; version 1's
   approval does not carry over. The upgrade then runs:
   - AppBoundry `admin export` and `admin restore` copy the live data into a staging state.
   - The new version is verified against that copy, and only then is the live version swapped.
   - The old process is stopped and its deployment record is marked superseded.
   - All 14 orders carry over without duplication, and the new field works over HTTP.
7. **Owner access.** An organization owner gets a fresh AppBoundry session for the application through
   `generations:openSession`; the UI uses it to open the app already signed in. Session tokens never appear in
   SI's records or history.
8. **Independence.** SI's runtime is closed, and the generated application keeps answering over HTTP.

**Verification gate.** In the second e2e test, the generated application's ROUND is tampered to round down, built
and deployed. `verify` returns `ok: false` with differences, which is what makes SI stop such an application
instead of declaring it live.

**Through the real UI.** `scripts/ui-walk.mjs` drives Chromium against `feltkit dev`:
- Sign in, create an organization, upload, answer questions.
- Approve, generate and deploy, with the same 118 / 14 / 1 / 0 / 5 result.
- Request a change, approve version 2, and upgrade.

The run had no console errors. Screenshots are in `docs/screenshots/`.

**Generation is deterministic.** Two separate runs produced the same version 2 artifact module digest
(`50abf465…`).

## Implemented

**Ingestion (`engine/inspect.ts`).**
- Formats are identified by their bytes, not their file names: XLSX/XLSM (zip) and CSV/TSV. XLS (BIFF/OLE) is
  recognised and rejected with "save as .xlsx".
- **Limits.**
  - 25 MB file, 200 MB uncompressed.
  - 5,000 zip entries.
  - 2 M cells and 200 sheets.
- **Safety.**
  - XML with DOCTYPE or ENTITY is refused.
  - Macros, external links and embedded objects are detected and reported. They are never executed: nothing in the
    workbook is executed at all.
- **What the inventory covers.**
  - Sheets and their visibility.
  - Defined names, tables, merged cells, data validation and conditional formatting.
  - Number formats, regions and their headers, column profiles, labelled outputs.
  - Every formula with its references and functions, and sheet dependencies.
- **Recomputation.**
  - Every non-volatile formula is recomputed by SI's own evaluator (about 60 Excel functions) and compared with the
    cached value.
  - On the fixture, **106 of 106 match**, 14 are volatile and 0 use unsupported functions.
- **CSV.** Cells starting with `= + - @` are kept as text and flagged as possible formula injection.
- **Determinism.** The same bytes and the same clock give the same inventory, and this is tested.

**Reconstruction (`engine/reconstruct.ts`).**
- Every finding is OBSERVED, INFERRED or PROPOSED.
  - OBSERVED findings always cite evidence; this is tested.
  - INFERRED findings carry confidence and basis.
  - PROPOSED findings change nothing until accepted.
- Evidence records name the sheet and range.
- Unknowns carry why they matter and their impact (critical, material or minor). Nothing is assumed for a critical
  unknown.
- On the fixture: 31 observed, 19 inferred, 12 proposed, 9 unknowns. All seeded anomalies are found.
- **No LLM is involved.**

**Specification (`engine/spec.ts`).**
- Format `si.process-spec/1`, identified by the SHA-256 of its canonical JSON.
- Built only from the reconstruction and explicit decisions: proposal accept/decline, answers, typed change
  operations (`addField`, `setParameter`, `addState`, `renameApp`), and lineage.
- Versions are immutable. A new version is written only when the digest changes, and the material differences
  from the previous version are listed.

**SI backend (`feltkit/`).**
- Every record is tenant-scoped to the organization: projects, workbooks (immutable), content-addressed blobs with
  digest-checked reads, analyses, evidence, findings, questions, specs, approvals, generations, deployments and
  changes.
- **Roles.**
  - Owner and admin may approve, deploy and delete.
  - Members may work on projects but not approve or deploy.
  - Viewers may read.
- **History.** An audit trail (`project_history`) is written in the same transaction as each change.
- **Approval** records:
  - the exact version and digest, and is refused for any other;
  - the approving person (agents and services are refused);
  - the time;
  - the statement;
  - the assumptions accepted, which must be accepted explicitly;
  - the open exceptions.
  - Approval is unique per version.
- **Generation** is refused unless the requested version has a matching approval, and only one may run at a time.
- **Deletion** is `projects:destroy`. It requires the project's name typed as confirmation and is refused while an
  application is running. It removes:
  - every record;
  - the stored workbook file;
  - the project's files on this host: generated sources (which contain migration data), artifacts and the stopped
    application's state.
- **Copies of customer data are not kept.** The rehearsal's staging copy and the export file are deleted as soon
  as they are used.
- **Fork** copies the evidence and decisions into an independent project and records its lineage.

**Factory (`factory/`).** It generates a complete FeltKit project:
- One collection and module per entity: list, get, create, update with optimistic concurrency, remove, workflow
  `advance`, owner-only `override` with a reason, and idempotent `importRows`.
- Settings, reports, activity history and `meta:about`.
- Roles owner, editor and viewer, and a spec-driven React UI.
- The calculation runtime, copied byte for byte from `engine/`.
- A README, the migration data, and behaviour tests that run against the built artifact.

It then builds, tests, deploys, migrates and verifies as described above. Each step's command, exit code, duration
and output tail is stored with the generation, and shown on the Generation screen.

**Seven screens (`src/screens/`).** Each screen leads with the outcome in plain language and one next action.
Everything technical is still there, behind collapsed "show more" sections:

| Screen | Shown first | Behind "show more" |
| --- | --- | --- |
| Upload | Drop the spreadsheet; then "We've read it", with sheets, formulas and % of calculations reproduced | File fingerprint (SHA-256), uploader, download of the original |
| Understanding | What the spreadsheet does; what it keeps track of; only the questions that have no safe default; a short "worth knowing" list | Decisions made for you (changeable); every finding by classification with its cell evidence; the workbook inventory and recalculation check |
| Proposed process | The app as cards, in four plain sentences (calculations kept, workflow, reports, data coming across) | Suggested improvements (include or skip); the full specification |
| Approval | One Approve button and one checkbox for the defaults | The defaults and your answers; the approval record (version, digest, approver, time); version history |
| Generation | "Build and launch my app"; a live five-stage tracker; "Your app is live" with **Open your app** | Build logs, tests and generated files with hashes |
| Deployment | "Your app is running", the result of checking it against the spreadsheet, Open and "Check it's healthy" | Runtime evidence and the full verification report; Stop; earlier versions |
| Evolution | "Change your app anytime" | Fork, history, delete |

**Opening the app.** "Open your app" signs the owner straight into the generated application. SI asks AppBoundry
for a session and opens the app with it in the URL fragment. The app stores it once and clears it from the address
bar; a fragment is never sent to the server. The browser walk-through confirms the app opens signed in at a clean
URL.

## Tested

`npm test` passes **24 of 24**: 11 engine, 3 interview-check, 2 Google Sheets import, 6 backend and 2 end-to-end tests, in about 50 s. This round added:
- **Engine tests:**
  - array semantics;
  - date and text functions;
  - structured references;
  - totals rows and summary grids;
  - repeated IDs, lookups and duplicate rows;
  - spelling variants and text numbers.
- **Backend test:** interrupted-generation recovery.

The corpus run (`node scripts/evaluate-corpus.ts`) is separate from `npm test`. It takes about 10 minutes, because it
builds and deploys five applications.
- **Engine:**
  - deterministic inspection and recompute;
  - classification and citations;
  - seeded anomalies;
  - critical unknowns are never assumed;
  - spec digest stability;
  - change validation;
  - the runtime reproduces 90+ workbook values;
  - rejection of XLS, XML entities, a 210 MB zip bomb, a zip without a workbook, and CSV formulas.
- **Backend:**
  - upload, job and records;
  - approval: wrong digest, wrong version, a member refused, duplicate approval, and re-approval required after a
    change;
  - **tenant isolation** across list, get, findings, inventory, download, spec, remove and fork, plus a user with
    no organization;
  - unsupported and unsafe files;
  - fork lineage;
  - deletion, including a refused path-traversal id and removal of host files.
- **End-to-end:** as above.

`tsc --noEmit` is clean across `engine`, `factory`, `feltkit`, `src`, `tests` and `scripts`.

## Partially implemented

- **Large uploads.** `workbooks:uploadLink` and `workbooks:register` exist, but they are not tested and not used
  by the UI. I could not confirm from the FeltKit types how the upload link returns the file id. The UI uploads
  inline, up to about 9 MB; the files service itself allows 25 MB.
- **Customisation by the customer.**
  - The generated source sits under `SI_DEPLOY_ROOT/<project>/source-v<N>-…/`, a plain FeltKit project they can
    change, build and run anywhere.
  - `generations:source` lists and reads its files but is untested and not in the UI. There is no download bundle.
  - Through SI itself, change requests offer four operations. Calculations cannot be edited through SI.
- **Roles in generated applications.** The behaviour tests check them against the artifact, but the workbook gives
  no evidence for them, so verification reports them as *unverified*.
- **Intelligence.** The `intelligence` service is configured but SI does not call it, and reconstruction is entirely
  deterministic. The owner interview exists as a measured, repeatable experiment (`assist/interview.ts`, 3 tests), not
  as a product feature. `docs/AI-ASSESSMENT.md` gives the results, what the check misses, and what must come before it
  is wired in.

## Missing

- **XLS (BIFF) parsing.** Evaluated and rejected with a clear message. Not implemented.
- **Deployment to appboundry.com (remote AppBoundry).** There are no credentials in this environment, and its
  documentation says untrusted execution is refused (`untrusted_execution_disabled`).
  - *Deployment* here means the **real AppBoundry runtime on SI's own host**, bound to 127.0.0.1, with no TLS and
    no public address.
  - Nothing claims a remote deployment.
- **Process supervision.** Generated applications are detached processes. They do not restart if the host
  restarts, and SI's record says "running" until someone runs **Check**.
- **Identity integration (AuthBoundry, SSO).** Users of a generated application are AppBoundry local users. Owners
  open it from SI with one click; anyone else needs an access key issued for them.
- **EVE integration.** FeltKit's EVE composition is "Phase 0 (investigation)… nothing here is implemented yet",
  so SI does not build on it. Nothing named "Org EVE" exists in the installed packages. See `docs/AI-ASSESSMENT.md`.
- **Time-based retention.** Deletion is explicit only.
- **Automated tests of the SI frontend.** It is exercised by `scripts/ui-walk.mjs`, which is run manually and not
  part of `npm test`.

## Known limitations and risks

- **No real customer workbooks yet.** The corpus is synthetic, and its cached values are LibreOffice's, not
  Excel's.
  - Not covered by the corpus: pivot tables, dynamic-array spills, cross-workbook links, and charts.
  - Reconstruction is measured against answer keys a person wrote, and the per-workbook reports show every
    disagreement.
- **SI runs on the FeltKit server target, not as an AppBoundry artifact.** The factory needs `child_process` and
  the filesystem to build and run applications, which the artifact refuses.
- **Generation runs inside one action**, taking about 25 s. If the SI process dies mid-run, the generation is marked
  interrupted after 30 minutes without progress, and new requests are allowed again. It is not resumed.
- **Generated applications are isolated only at the process and state level.** Each has its own state directory,
  process and port, but they run under the same OS user as SI, with no sandbox.
- **Ambient Managed FeltDB environment variables.** This container sets `FELTDB_URL`, `FELTDB_NAMESPACE` and
  related variables pointing at a Managed FeltDB. SI's local runs, the tests and the factory's child processes strip
  them, and nothing here touched that database. Deploying SI against it would need its token and a deliberate
  decision.

## Remaining work, by kind, in order of value

**Correctness.** Each item is measured by the corpus harness: rerun it and compare.
1. Read hidden rows and columns, so they appear in evidence (8 answer-key items missed).
2. Recognise lookup tables that share a sheet with settings, or sit side by side (6 entities, and most of the 8
   relationship misses follow from them).
3. Model labelled figures and dashboard cells that read recognised tables (48 calculations recompute correctly but are
   not part of the specification).
4. Per-row formula comparison: one row with a different formula, or a constant typed in place of a named setting
   (4 overrides and 3 data issues).
5. Candidate near-duplicates by a shared email or address, raised as questions.
6. Test with real customer workbooks saved by Excel, under the process in `docs/evaluation/README.md`.
7. XLS (BIFF), if customers need it.

**Customer experience.**
1. **Fewer, better questions.** SI asks 15–57 per workbook, where a person would ask 8–9.
   - A deterministic grouping by table, record type or sheet already gets to 35 across the corpus; word those first.
   - The measured model interview (61, in plainer language) is the comparison to test with real owners
     (`docs/AI-ASSESSMENT.md`).
   - Also: SI's roles question uses an order-shop example ("mark an order paid or change prices") for every workbook.
     It should come from the workbook's own statuses.
2. **Show "difference requiring customer review" items as a short review list** in the Deployment screen, with
   accept or correct.
3. A source download bundle, and editing calculations through change requests.
4. Identity for generated applications: AuthBoundry or SSO instead of issued access keys.
5. Tested large-file upload through `uploadLink`.

**Infrastructure** (detail in `docs/PRODUCTION-READINESS.md`).
1. A real deployment target: remote AppBoundry once it executes organization code, or a supervised host with TLS.
2. Process supervision and restart for generated applications.
3. OS-level isolation between generated applications.
4. Generation as a durable, resumable job.
5. Rollback: keep the pre-upgrade export until the new version is confirmed.
6. Time-based retention.
