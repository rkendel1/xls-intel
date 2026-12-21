# spreadsheet-intelligence

A FeltKit application for building a SaaS product: one product, three audiences. Your team plans and builds it
together, the public sees what you publish, and your customers get a portal of their own. It comes with accounts,
organizations with members, roles and invitations, live collaboration, a roadmap, a public page, customer requests,
an activity history, and a product agent that proposes work and waits for a person's approval. Each environment
keeps all of its state in one FeltDB instance, the agent's sessions included.

## Quick start

```bash
npm install
npm run dev
```

`npm run dev` prints the app's address (port 3000 unless it is taken) and Studio's link.

- Sign in as a development user (**Ada**, **Lin**), with an e-mail address and a password, or with a one-time
  link or code: in development, e-mail goes to a local inbox that `feltkit dev` prints.
- Create an organization, set up your product, add a feature to the roadmap, and invite someone (open the
  invitation link in another browser or a private window and sign in as Lin).
- **The agent's model.** By default it uses `openai/gpt-5-mini` through Vercel AI Gateway: set
  `AI_GATEWAY_API_KEY` before `npm run dev` (or change the model in `agent/agent.ts`). Without a key, run it with
  `SAASKIT_AGENT_MODEL=deterministic npm run dev`: a scripted test model that makes fixed choices through the same
  tools, authorization and approvals.

Development state lives in `.feltkit/development/` (ignored by git). Delete that folder to start over. Build output
and local state (`.feltkit/`, `.eve/`, `.output/`) are generated and ignored by git.

## What's in the project

| Path | What |
|---|---|
| `feltkit/app.ts` | Roles, organizations (`auth.tenant`), sign-in, the agent (`eve`), shared settings |
| `feltkit/model.ts`, `product.ts`, `features.ts` | The product, its features and roadmap |
| `feltkit/discussion.ts`, `attachments.ts`, `activity.ts` | Comments and reactions, files, the activity feed |
| `feltkit/site.ts` | The public page: the team's draft, and what was published |
| `feltkit/customers.ts` | Customers, their portal and their requests |
| `feltkit/assistant.ts` | What the product agent can do (proposing a feature needs a person's approval) |
| `agent/` | The product agent (eve): `agent.ts`, `instructions.md`, its tools (one per capability), `channels/eve.ts` |
| `src/` | The web app (React) |
| `shared/rules.ts` | What the screens and the backend both decide |
| `tests/` | Tests against real FeltDB, real authorization |

## How it works

- **Everything belongs to an organization.** A member sees exactly their organization, and a removed member is
  refused on their next call. Roles are per organization: owner, admin, member, viewer.
- **Shared and live.** The screens are live queries: a change by anyone (or the agent) re-renders every member's
  screen, and a write based on something another member changed since is refused (`CONFLICT`).
- **Public is a projection.** The public page shows only what the team published. Customers see their own requests
  and what was published, nothing of the team's workspace.
- **The agent works, under rules.** It is a member with the `agent` role and acts only through this app's
  capabilities, under a grant from the person it works with: it can never do what that person could not. Proposing
  a feature is `approval: "required"`: the agent pauses until a person approves that exact call.
- **History is recorded as it happens.** The activity feed is a query over the audit trail (`app.auditTrail`),
  written in the same transaction as each change.

## Testing

```bash
npm test
```

runs `tests/**/*.test.ts`. Each `createTestApp()` gets its own temporary FeltDB instance. The tests are also the
shortest description of how to call the backend as a given person: start with `tests/collaboration.test.ts`.

## Deploying

FeltKit doesn't host your app; it builds what you run, for the way you want to run it:

| Target | What runs | Data |
|---|---|---|
| `appboundry` | A signed artifact on an AppBoundry host (no agent) | The host's |
| `container` (default) | Everything in one container | FeltDB state on a volume |
| `hosted` | A separate app container | Managed FeltDB, hosted for you, from the artifact's contract (it declares AppPort Services' collections too) |
| `self-hosted` | A separate app container | A FeltDB server you operate (`feltdb-server`), in this app's namespace |
| `vercel` | Vercel's container runtime (beta), scaling with traffic | Managed FeltDB, or your FeltDB server with `--data self-hosted` |

Each target's `DEPLOY.md` spells out its contract: what to set, where state lives and how to
recover it, what stops startup, and how to upgrade and roll back. A target never changes where
state is stored: the container target refuses `FELTDB_URL`, and the others refuse to start
without their FeltDB settings.

1. **Check what production needs.**

   ```bash
   npx feltkit readiness --env production
   ```

2. **Build and verify.** It asks which target (or pass `--target container`, `hosted`, `self-hosted` or `vercel`):

   ```bash
   npm run deploy
   ```

   This builds the backend and frontend, boots the production build against throwaway state
   to prove it serves, and writes `.feltkit/deploy/` with a `Dockerfile`, `docker-compose.yml`,
   `fly.toml`, `.env.example` (exactly the variables it needs) and `DEPLOY.md`. Each deploy
   replaces it, keeping production state a previous run kept inside it. It prints the commands
   to run next.

3. **Run it.** Everything in one container:

   ```bash
   docker compose -f .feltkit/deploy/docker-compose.yml up --build
   ```

   Or with Node, from the artifact (data in its `.feltkit/production`):

   ```bash
   cd .feltkit/deploy
   ```

   ```bash
   npm ci --omit=dev
   ```

   ```bash
   npm start
   ```

   With Managed FeltDB (`--target hosted`), create the app and its key from the artifact's
   contract (`npx feltdb init-managed --contract .feltkit/deploy/feltdb.contract.json
   --runtime-scopes minimal`), put `FELTDB_URL`, `FELTDB_APPLICATION_ID` and `FELTDB_TOKEN` in
   `.feltkit/deploy/.env`, then run the same `docker compose` command. With your own FeltDB
   server (`--target self-hosted`), create a key for the app's namespace (`feltdb-server keys
   create --keys <keys.json> --name spreadsheet-intelligence --namespace spreadsheet-intelligence --scope state:read,state:write`) and
   put `FELTDB_URL` and `FELTDB_TOKEN` in `.env`. On Vercel (`--target vercel`), create the app in
   Managed FeltDB (`npx feltdb init-managed --contract .feltkit/deploy/feltdb.contract.json
   --runtime-scopes minimal`, which writes `.env.local`), then run `npx feltkit vercel deploy`. It links
   the Vercel project the first time, uploads only the settings the deployment needs, deploys, and
   signs you in: it prints the app's URL, your session token, and a one-time link to production
   Studio. On Cloudflare (`--target cloudflare`), the same with `npx feltkit cloudflare deploy`
   (Docker must be running: wrangler builds the image locally). Either container refuses to start without its
   settings, and checks the database answers, so it never keeps data on its own disk. For
   Fly.io, plain Docker, or other hosts, follow `.feltkit/deploy/DEPLOY.md`.

   Open <http://localhost:3000>.

4. **Sign in.** Production has no development sign-in (Ada and Lin are for development). Anyone can create an
   account (`auth.accounts` in `feltkit/app.ts`); an account is a `person`, and what a person may do comes from
   their role in each organization: whoever creates an organization owns it, and owners and admins invite others as
   admin, member or viewer. Passwords are stored only as a scrypt hash, in the app's own FeltDB. To close
   sign-up, set `signUp: false`; to use your own login instead, see `auth.authenticate`.

   Sign-in in production: e-mail and password, and GitHub or Google through FeltKit's sign-in broker, work as
   they are. The e-mailed link and code appear once mail can be delivered: set `MAILPORT_URL` (and
   `MAILPORT_API_KEY`) for your Mailerport service, and `SAASKIT_MAIL_FROM` for the sender.

   The agent runs in the same container, supervised by FeltKit, with its sessions under the same state
   volume. Give it its model key (`AI_GATEWAY_API_KEY` for the default model), or set
   `SAASKIT_AGENT_MODEL=deterministic` to run the scripted test model.

   On AppBoundry (`--target appboundry`), the application is built as one signed artifact. People sign in through the
   AppBoundry host, which also decides how invitations are delivered, and the product agent does not run there. The
   build prints what the host has to provide.

   Operators and scripts can still get a session token without an account:
   `npx feltkit session create --env production --type user --id <id> --role <role>` in the
   project's folder (it uses the deployment's FeltDB settings from `.env.local`). For the
   one-container Docker run, use a one-off container on the same volume while the app's container
   is stopped:

   ```bash
   docker run --rm -v spreadsheet-intelligence-data:/data spreadsheet-intelligence node node_modules/@feltdb/feltkit/bin/feltkit.js session create --env production --type user --id you --role person
   ```

5. **Manage it.** On Vercel, production Studio is on (at `/_feltkit/` of your app). Run
   `npx feltkit manage` for a one-time sign-in link, or use **Manage in production Studio** on
   the Settings page of your local Studio (`npm run dev`), which also shows where production's data
   is and links to the live app.

**Production settings** (from your secret manager, never in the repository). With one
container, none is required:

| Variable | What it's for |
|---|---|
| `FELTDB_URL`, `FELTDB_APPLICATION_ID`, `FELTDB_TOKEN` | Managed FeltDB (`--target hosted`) |
| `FELTDB_URL`, `FELTDB_TOKEN` | Your FeltDB server (`--target self-hosted`) |
| `FELTKIT_WEBHOOK_PRIVATE_NETWORKS` | `1` lets webhooks reach receivers on private networks (refused by default outside development) |
| `FELTKIT_API_KEY_VERIFIER_KEY` | Hosted and self-hosted: 32+ random bytes (`openssl rand -base64 32`). In one container it is generated once and kept beside the state on the volume |
| `FELTKIT_CREDENTIAL_<ID>` | Credential values, e.g. `FELTKIT_CREDENTIAL_ANTHROPIC` for `credential-ref:anthropic`. Keys you entered in Studio are development-only and are not deployed |
| `FELTKIT_STATE_DIR` | Where local state lives (the container image uses `/data/state`, on the volume) |
| `FELTKIT_OPERATOR_KEY` | Optional: signs operator sign-ins for production Studio |
| `FELTKIT_PORT`, `PORT` | The port to listen on, exactly (`--port` wins over both, `FELTKIT_PORT` over `PORT`). Unset: the first free port from 3000 |

**Production Studio.** Studio isn't served in production unless `FELTKIT_DASHBOARD=1`. Then
operators sign in with a one-time grant you create on the host
(`npx feltkit operator grant --id <id> --role <role> --env production`). Production Studio
is for operating the app; data edits and service configuration stay development tools.
To move non-secret configuration between environments, use
`npx feltkit config export` and `npx feltkit config import <file> --env production --dry-run`.

To deploy on Managed FeltDB, where no host keeps state, start from
`npm create feltkit@latest <dir> -- --template managed`; its README walks through setup.

## Commands

npm scripts:

| Script | Runs |
|---|---|
| `npm run dev` | `feltkit dev`: backend, frontend, Studio and hot reload |
| `npm test` | `feltkit test`: the tests, against isolated test environments |
| `npm run build` | `feltkit build`: bundle the backend, build the frontend, verify the bundle |
| `npm run build:<surface>` | build for one surface: `web`, `extension` (browser extension), `appboundry` (signed artifact) |
| `npm start` | `feltkit start`: run the production build |
| `npm run deploy` | `feltkit deploy`: build a verified deployment artifact |
| `npm run deploy:<target>` | the same for one target, without the question: `appboundry`, `appboundry-self-hosted`, `container`, `hosted`, `self-hosted`, `vercel`, `cloudflare`, `fly` |
| `npm run inspect` | `feltkit inspect`: status, state location, functions, services, recent activity |
| `npm run typecheck` | `tsc --noEmit` |

Every `feltkit` command (run as `npx feltkit <command>`; `--help` on any of them for its options):

| Command | What it does |
|---|---|
| `dev [--port 3000]` | Development environment: backend, frontend, Studio, hot reload |
| `build` | Bundle the backend, build the frontend, load the bundle to verify it |
| `start [--port $PORT]` | Run the production build (the `production` environment) |
| `test [files…]` | Run `tests/**/*.test.ts` against isolated test environments |
| `deploy [--out <dir>]` | Build, verify the production build boots, write a Node/Docker artifact |
| `inspect [--json]` | What the app is, where its state lives, and what it's doing |
| `readiness [--env production]` | What an environment has and lacks before production, with fixes |
| `model show` / `model set` | Show or choose the model that makes agent decisions |
| `credential set` / `status` / `remove` | Store an API key (from a hidden prompt or stdin, never an argument), see where each credential comes from, or erase one |
| `config export` / `import` | Move non-secret configuration (variables, webhook endpoints, …) between environments |
| `session create` / `list` / `revoke` | Sessions for agents and service accounts |
| `operator grant` | A one-time production Studio sign-in for an operator |
| `codegen` | Regenerate `feltkit/_generated/api.ts` |
| `contract` | Write the FeltDB application contract (Managed FeltDB) |
| `doctor` | Check Node, dependencies and running servers for problems |
| `skills install` / `check` | Add or validate the FeltKit skills for coding agents (Claude Code) |

## Using a coding agent

```bash
npx feltkit skills install
```

adds the FeltKit skills to `.claude/skills/`, so Claude Code knows how to build, test and
operate this app.

## When something's wrong

- `npx feltkit doctor` checks Node, dependencies and running servers.
- `npx feltkit inspect` shows the environment's state, functions and recent errors.
- Studio → **Activity** shows every operation: who ran it, what was decided, and what FeltDB
  committed.
- Errors carry a code (`FORBIDDEN`, `INVALID_ARGUMENT`, `NOT_FOUND`, …) and usually a hint with
  the fix.

FeltKit documentation ships with the package: `npx feltkit docs` lists it (guarantees, transactions,
security, agents, path to production, backup) and `npx feltkit docs <name>` prints one. The same files
are in `node_modules/@feltdb/feltkit/docs/`, and online at
<https://cdn.jsdelivr.net/npm/@feltdb/feltkit/docs/README.md>.
