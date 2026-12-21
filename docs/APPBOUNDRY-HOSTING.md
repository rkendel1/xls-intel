# Hosted AppBoundry: what exists, what SI uses, and what is missing

Investigated on 2026-12-21 from the installed packages (`@feltdb/feltkit` 0.6.11, `@appport/appboundry` 1.18.0), their
documentation, the AppBoundry repository (`rkendel1/appboundry`, main at `aca31ca`), and the live portal. Nothing here is
assumed; each row names its source.

## The mechanisms that exist

| Mechanism | What it is | Source | Used by SI today |
|---|---|---|---|
| `appboundry run <app> --state <dir>` | The AppBoundry runtime on one machine: serves a verified `appboundry.app/1` artifact with its own FeltDB state, operator-issued sessions, contract and migration enforcement | `@appport/appboundry` README | **Yes**: every generated app runs this way, as its own process, with its own state directory, on the machine that runs SI |
| `feltkit deploy --target appboundry` | Uploads the verified artifact to an AppBoundry **portal** (control plane), which registers it, stores it immutably, places a deployment on an execution host, and reports Running only with the runtime's evidence of this build's module | FeltKit `docs/APPBOUNDRY.md`, `docs/APPBOUNDRY-DEPLOY-CONTRACT.md`; AppBoundry `docs/contracts/feltkit-deploy/CONTRACT.md` | **No** (blocked, below) |
| Forkable definitions, fork grants, fork lineage | `distribution: { visibility: "public", forkable: true, license }` makes the build emit a definition package; `feltkit create --fork <app>@<artifactId>` retrieves it with a fork grant; the portal records lineage | FeltKit `docs/APPBOUNDRY.md` "Forkable applications"; AppBoundry `docs/forkable-definitions.md` | **No** (blocked, below) |
| `appboundry connect --edge <url>` | Shares a local application through an AppBoundry edge (a tunnel) | `@appport/appboundry` `dist/connect-cli.js` | No: a tunnel to this machine is not a deployment |

## The live portal

`https://appboundry.com` answers. Every API route answers `401 {"code":"AUTHENTICATION_REQUIRED"}` without a deploy token
(`GET /api/deploy-tokens/self`, `GET /api/applications/{id}/hosting`, checked 2026-12-21).

## Why hosted deployment is not done, precisely

AppBoundry's own records say what a deploy token would and would not achieve today:

1. **Credential.** An organization deploy token (`abd_…`), issued on the portal by an owner or admin of the organization. It
   was requested in this session through the environment's secure credential form and **declined**. Nothing was deployed.
2. **Execution gate.** "Customer execution stays disabled in production until an operator pins a released runtime that passed
   `scripts/verify-runtime-release.mjs`" (`docs/feltkit-deploy-readiness.md` §3–4). Until then a deployment is answered with
   `NO_EXECUTION_CAPACITY (untrusted_execution_disabled)`: the artifact is stored and nothing runs (FeltKit `docs/APPBOUNDRY.md`).
   So a token alone would give an upload and an acceptance, not a running application. The platform operator opens this gate
   (`APPBOUNDRY_VERIFIED_RUNTIMES`, a verified, registered, healthy execution host).
3. **Routing.** "None. `address: null`, `routing.status: unavailable`" (`docs/feltkit-deploy-readiness.md` §2): a Running
   hosted deployment has no customer-reachable address yet. Designed (Caddy on `*.appboundry.run`), not implemented.
4. **Forks.** Definition publication, fork grants and lineage are "implemented on branch `claude/forkability-production`; not
   deployed" (`docs/forkable-definitions.md`). The deploy stops at the definition step on a portal without those routes.
5. **Accounts.** Generated apps use operator-issued sessions (no `auth.accounts`). Managed built-in accounts (FK-GAP-013) are
   not supported on AppBoundry hosts, so owner sign-in on a hosted app would be through the portal issuing a session; SI's
   one-click sign-in link is built from a session issued by the local runtime's operator CLI.

The only acceptance-level proof of the full hosted path is AppBoundry's own `packages/appboundry-agent/test/feltkit-deploy-e2e.test.ts`,
which runs the real portal, agent, Docker driver and runtime **locally**, and says "nothing here touches production".

## What would make the hosted acceptance test possible

In order, each owned by the AppBoundry platform owner:

1. Open customer execution on the portal: publish and pin a verified runtime, register a healthy execution host.
2. Deploy the forkability branch to the portal (or merge it), if forks are to be published and recorded by AppBoundry.
3. Implement routing, if the deployed app must be reachable from a browser.
4. Issue an organization deploy token and put it in this environment's network secrets for `appboundry.com`
   (or `APPBOUNDRY_URL`/`APPBOUNDRY_TOKEN` for CI).

With those, SI's deploy step becomes `feltkit deploy --target appboundry` on the generated project. That step is not wired
into SI: wiring it now could only be tested against a stand-in portal, which would prove the client, not AppBoundry.

## What SI does instead, and how it is labelled

SI deploys each generated app on the **local AppBoundry runtime**: the real runtime, the real artifact, its own state, its own
process that keeps running when SI stops. The UI says "Runs on: local AppBoundry runtime (this host)". This is reported as
**local AppBoundry deployment**, never as hosted.
