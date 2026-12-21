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

All figures below come from runs in this session.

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

`npm test` passes **11 of 11**: 4 engine, 5 backend and 2 end-to-end tests, in about 35 s.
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
- **Intelligence.** The `intelligence` service is configured but unused. The planned optional `interpret` action
  was not built. It would have added INFERRED or PROPOSED findings citing existing evidence. Reconstruction is
  entirely deterministic.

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
- **Org EVE integration.** Not done.
- **Time-based retention.** Deletion is explicit only.
- **Automated tests of the SI frontend.** It is exercised by `scripts/ui-walk.mjs`, which is run manually and not
  part of `npm test`.
- **A polished UI for the generated application.** It is functional (tables, forms, workflow, reports, settings,
  history) but plain.

## Known limitations and risks

- **One fixture.**
  - Real workbooks will include things the fixture lacks: pivot tables, array and dynamic-array formulas, several
    tables on one sheet, cross-workbook links, and functions outside the roughly 60 supported.
  - The engine reports what it cannot evaluate rather than guessing, but how much it reconstructs on other
    workbooks is unmeasured.
- **SI runs on the FeltKit server target, not as an AppBoundry artifact.** The factory needs `child_process` and
  the filesystem to build and run applications, which the artifact refuses.
- **Generation runs inside one action**, taking about 25 s. If the SI process dies mid-run, the generation stays in
  a non-terminal state and blocks new requests. There is no stale-run timeout yet.
- **Generated applications are isolated only at the process and state level.** Each has its own state directory,
  process and port, but they run under the same OS user as SI, with no sandbox.
- **Ambient Managed FeltDB environment variables.** This container sets `FELTDB_URL`, `FELTDB_NAMESPACE` and
  related variables pointing at a Managed FeltDB. SI's local runs, the tests and the factory's child processes strip
  them, and nothing here touched that database. Deploying SI against it would need its token and a deliberate
  decision.

## Remaining work, in order of value

1. Real deployment target: remote AppBoundry, or a supervised service with TLS on a host.
2. A corpus of real customer workbooks, to measure reconstruction coverage; extend the function set from that.
3. A stale-generation timeout and recovery; move generation to a durable job.
4. A source download bundle, and editing calculations through change requests.
5. Tested large-file upload through `uploadLink`.
6. Identity: AuthBoundry or SSO for generated applications, replacing issued access keys.
7. A more polished UI for generated applications.
8. An optional model-assisted interpretation step, constrained to cite existing evidence and kept separate from
   OBSERVED.
9. XLS support, if customers need it.
