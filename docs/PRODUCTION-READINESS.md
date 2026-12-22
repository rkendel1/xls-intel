# Production readiness: gap assessment

**Conclusion: not production-ready.** The whole lifecycle runs end to end on one machine:

- upload, inspection, reconstruction and specification;
- approval, generation, type-check, build and test;
- deployment to a local AppBoundry runtime, migration and verification;
- upgrade with a staged rehearsal.

It is tested and browser-verified on that machine. The largest gaps are outside this code:

- Hosted AppBoundry does not run customer code yet.
- Generated applications run as processes on the SI host.

Neither has been tested in a production-shaped environment.

Each row below separates three things:

- **Tested**: there is evidence in this repository (a test, a browser walk, or a recorded run).
- **Assumed**: designed or documented, but not exercised here.
- **Gap**: known missing work.

Nothing below was run against a production environment or production data.

## Hosting and deployment

| Area | Tested | Assumed / not tested | Gap |
|---|---|---|---|
| **Hosted AppBoundry** | Nothing. Every deployment in this repository is `appboundry run` on the SI host, bound to 127.0.0.1. | FeltKit's shipped `docs/APPBOUNDRY.md` says hosted AppBoundry stores artifacts but refuses to run an organization's code (`NO_EXECUTION_CAPACITY (untrusted_execution_disabled)`) until its isolation release gate opens. It also says a running deployment has no public route yet. | **Blocking.** There is no hosted target that runs these apps today. SI's `deploy()` must gain a hosted path (`feltkit deploy`) once AppBoundry opens execution. Until then a "deployment" is a local process. |
| **App isolation** | Each app has its own process, state directory, port and users. The backend runs inside AppBoundry's WASM guest, with no imports, no filesystem and no network (per `APPBOUNDRY.md`). `tests/si.test.ts` proves one organization cannot read another's workbook, evidence or specifications. | That the WASM guest boundary holds against generated code. The code is generated deterministically from an approved spec, not written by the customer. Workbook strings enter it only as JSON literals. | All apps share the SI host's OS user, disk and CPU. There are no per-app resource limits (memory, CPU, disk quotas) and no network policy. **Do not run apps for multiple customers on one shared host** until each runs under its own OS user, container or hosted runtime. |
| **Process supervision** | The deployment record holds the pid. "Check it's healthy" probes `admin status` and HTTP. `stopDeployment` works. | — | Nothing restarts a crashed app. Nothing restarts the apps after the SI host reboots. Needs a supervisor (systemd or a container orchestrator) or hosted AppBoundry. |
| **Public access / TLS** | None. Apps bind to loopback. | — | Needs a reverse proxy with TLS, per-app hostnames, and HSTS. The SI "Open your app" link assumes the user's browser can reach the app's URL. |

## Identity and access

| Area | Tested | Assumed / not tested | Gap |
|---|---|---|---|
| **SI sign-in and roles** | FeltKit accounts with organizations as tenants. Roles are owner, admin, member and viewer. Approval and deployment need an approver: `tests/si.test.ts` shows a member is refused both. | — | SI in dev uses the dev sign-in. Production needs FeltKit accounts (password or OIDC via the sign-in broker) configured and tested. |
| **Owner access to the generated app** | One-click open: SI issues a 30-day AppBoundry session for the signed-in person (`openSession`) and passes it in the URL fragment. The app stores it and removes it from the address bar (browser-verified). The token is never stored in SI records (`tests/e2e.test.ts`). | That a 30-day bearer session is acceptable. | No revocation UI. Sessions can only be revoked with `appboundry admin` on the host. The fragment token passes through the browser's history state briefly. The generated app has no user management screen: adding colleagues needs `appboundry admin users add`. |
| **Generated-app roles** | Owner, editor and viewer are enforced server-side. Tested in the generated behaviour tests and browser-walked (the viewer sees no create or settings controls). | — | Verification marks roles "unverified" because no viewer session is exercised during `verify`. Add one. |

## Data handling

| Area | Tested | Assumed / not tested | Gap |
|---|---|---|---|
| **Upload limits** | 25 MB file, 200 MB uncompressed, 5,000 zip parts, 2 M cells and 200 sheets. Zip bombs and wrong types are rejected with a reason (`tests/si.test.ts`). | — | There is no per-organization quota (count or total bytes), and no rate limit on uploads or analyses. |
| **Parsing safety** | XLSX is read as XML only. Macros are never executed: `vbaProject.bin` is read as text within size limits ([MACROS.md](MACROS.md)). External links are counted, not followed. CSV formula injection is kept as text (`tests/si.test.ts`). | That the XML parser (written in-house, in `engine/xml.ts`) has no pathological inputs beyond those tested. | Parsing runs in the SI server process. A parser hang or memory blow-up affects every tenant. Move inspection to a bounded worker (time and memory limits) and fuzz the XML and zip readers. |
| **Storage** | Workbooks live in FeltKit files. Evidence and specs live in FeltDB, tenant-scoped. Large blobs are deduplicated by digest per project. | That FeltDB local storage is adequate. | Production needs FeltDB server or managed FeltDB (`FELTDB_URL`) and a backup schedule (`docs/BACKUP.md` in FeltKit). Neither is configured or tested here. Several reads use fixed `limit`s (200 projects per list, 2,000 findings per analysis) that silently truncate beyond them. |
| **Retention and deletion** | `destroy` removes the project's records, files and the generated app's host directory, with a path-traversal guard. It is tested. | — | There is no automatic retention period, so uploaded workbooks are kept until someone deletes them. The audit trail is kept by design: it records that deletion happened. FeltDB operation history must be bounded with `feltkit({ history })` (`RETENTION.md`); not configured. The generated app's own data has no retention policy. |
| **Audit** | SI records every upload, analysis, answer, approval (who, exact digest), generation, deployment, check, session issue, interruption and deletion in `project_history`. Generated apps record every create, update, status change, override and import. | — | There is no export of the audit trail for a customer or auditor. |

## Long jobs and recovery

| Area | Tested | Assumed / not tested | Gap |
|---|---|---|---|
| **Long jobs** | Inspection runs as a FeltKit job, re-authorized on each attempt. Generation is a FeltKit action with bounded steps: build 5 min, tests 10 min. | Not tested: what happens to a running generation when the browser that started it disconnects. FeltKit documents that aborting the request aborts the action's *model* call; its effect on a non-model action is not documented. | Generation runs inside the request that started it. If the server restarts, the run stops. Move it to a durable job. |
| **Interrupted generation** | **Fixed this round:** a generation with no progress for 30 minutes is recorded as interrupted (failed, with a reason, and in project history). It no longer blocks the project forever. Tested in `tests/si.test.ts`. | — | An interruption *during an upgrade swap* can leave the old app stopped. The interruption message tells the owner to check health. Nothing restores the old app automatically. |
| **Failed upgrade** | The rehearsal runs the new version against a copy of the live data and verifies it before the swap. Verification refusing a wrongly computing app is tested (`tests/e2e.test.ts`, tampered rounding). A successful upgrade keeps data and behaviour (e2e test, plus a browser check: version 2, all records kept, new field saves). | That a *failed rehearsal* leaves the live app untouched. The code stops before the swap, but no test drives a rehearsal to failure. | Add that test. |
| **Rollback** | The previous version's generated source and artifact are kept on disk (`source-v<N>-…`). | — | **No rollback exists.** The data export taken for the rehearsal is deleted as soon as the rehearsal restore finishes, to keep no extra copy of customer data. The live state is migrated forward in place. Rollback needs a retained, access-controlled pre-swap export, plus "Go back to version N" (stop, restore, start the previous artifact, verify), with a test. |
| **Fork** | Fork copies evidence and the approved spec into an independent project. Tested. | — | A fork does not copy a running app's live data. That is by design, but undocumented to the user. |

## What would make this production-ready, in order

1. A real execution target: hosted AppBoundry when it opens, or per-app containers with resource limits, a supervisor, and TLS routing.
2. Durable generation jobs, plus rollback (a retained pre-swap export and "Go back to version N") with a test.
3. Inspection in a bounded worker; fuzzing the zip and XML readers.
4. Production identity for SI (accounts or OIDC), session revocation, and user management for generated apps.
5. Managed FeltDB, backups, history retention, per-organization quotas, and an audit export.
