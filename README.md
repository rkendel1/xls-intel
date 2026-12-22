# Spreadsheet Intelligence

Upload the spreadsheet that runs part of your business. Spreadsheet Intelligence (SI) works out the process encoded
in it and proposes an improved workflow. Once you approve an exact version of that specification, SI generates a
FeltKit application that runs on AppBoundry independently of SI. Every conclusion cites the cells it came from, and
nothing is generated without that approval. The running application is checked against the workbook before it is
declared live.

What was built, tested and proven, and what was not, is in [REPORT.md](REPORT.md).

## Quick start

Requires Node 26 (FeltKit 0.6.11). If the environment carries `FELTDB_*` variables for a Managed FeltDB, unset them
for local work: SI and the applications it generates keep their own local state.

```bash
npm install
npx feltkit skills install
```

```bash
SI_DEPLOY_ROOT=.feltkit/si-apps npm run dev
```

Then:

1. Sign in as the development user **Ada**.
2. Create an organization.
3. Upload `fixtures/order-tracker.xlsx`, or paste the link of a Google Sheet shared "Anyone with the link"
   (see [docs/GOOGLE-SHEETS.md](docs/GOOGLE-SHEETS.md)).
4. Follow the seven steps: Upload → Understanding → Proposed process → Approval → Generation → Deployment → Evolution.

## Layout

| Path | What |
| --- | --- |
| `engine/` | Deterministic, dependency-light TypeScript (fflate only). Safe XLSX/CSV inspection (`inspect.ts`, with Google Sheets' export format in `google.ts`), formula parser and evaluator (`formula.ts`, `calc.ts`), reconstruction into evidence, findings and unknowns (`reconstruct.ts`, `model.ts`), the versioned business-process specification (`spec.ts`), the migration plan (`migrate.ts`), and the calculation runtime that generated applications embed (`runtime.ts`). |
| `factory/` | Generates a FeltKit application from an approved specification (`generate.ts`). `pipeline.ts` builds the AppBoundry artifact, runs its behaviour tests, deploys it on the AppBoundry runtime, migrates the data, verifies it against the workbook and stages upgrades. |
| `assist/` | The owner's interview: SI's questions as plain decisions (`decisions.ts`, deterministic), and optional rewording by a model with the check on what comes back (`wording.ts`, `interview.ts`). See `docs/OWNER-INTERVIEW.md`. |
| `feltkit/` | SI's backend: tenant-scoped projects, workbooks, evidence, findings, questions, specifications, approvals, generations and deployments, with an audit trail. |
| `src/` | SI's frontend, one screen per step in `src/screens/`. |
| `corpus/` | Five synthetic business workbooks with answer keys, for evaluation (see `docs/evaluation/README.md`). |
| `fixtures/` | `google-orders.xlsx` (Google Sheets' export format, with Google-only functions) and its builder; `order-tracker.xlsx` and the script that builds it. The script writes the file with openpyxl, then recalculates it with LibreOffice so the cached values come from an independent spreadsheet engine. |
| `tests/` | Engine unit tests, backend tests, an end-to-end test onto a real AppBoundry runtime, and the verification gate test. |
| `scripts/` | `inspect.ts`, `reconstruct.ts` and `factory-smoke.ts` (command-line runs of each stage), `evaluate-corpus.ts` (the corpus evaluation), `benchmark-fetch.ts`, `benchmark-workbooks.ts` and `benchmark-report.ts` (real workbooks, without an answer key), `evaluate-assist.ts` (the first model interview experiment; needs `BENCH_API_KEY`), `evaluate-wording.ts` (the owner's interview with and without a model, any provider), `benchmark-cost.ts` (what the model call costs, by provider), `provider-check.ts` (a model provider's failure modes), `interview-walk.mjs` (drives the owner's decisions in Chromium), `ui-walk.mjs` (drives SI's UI in Chromium), `google-walk.mjs` (Google Sheets import through SI's UI, against a local replay of Google) and `app-walk.mjs` (drives a generated application in Chromium). |
| `docs/` | `evaluation/` (corpus results and compatibility matrix), [`ACCOUNTING-BENCHMARK.md`](docs/ACCOUNTING-BENCHMARK.md) (**what SI can and cannot do with 80 real workbooks**), [`SPREADSHEET-BENCHMARK.md`](docs/SPREADSHEET-BENCHMARK.md) (298 more, of every kind, and merged cells), [`SUBTOTAL-AND-NAMES.md`](docs/SUBTOTAL-AND-NAMES.md) (**latest run of both**: `SUBTOTAL`, named formulas, hidden sheets), `MACROS.md`, `HACKATHONS.md`, `GOOGLE-SHEETS.md`, `OWNER-INTERVIEW.md` (decisions, optional AI wording, provider setup), [`INFERENCE-COST-FOLLOWUP.md`](docs/INFERENCE-COST-FOLLOWUP.md) (**current** cost and quality by provider, and recommendation), `INFERENCE-COST.md` (the first benchmark, superseded), `AI-ASSESSMENT.md`, `PRODUCTION-READINESS.md`, screenshots. |

## Commands

```bash
npm test
```

Runs all tests; the end-to-end tests take about 45 s. `SI_E2E=0 npm test` skips them.

```bash
node scripts/inspect.ts fixtures/order-tracker.xlsx
```

Prints the deterministic inventory.

```bash
node scripts/factory-smoke.ts fixtures/order-tracker.xlsx /tmp/si-smoke
```

Runs the factory without the SI server.

```bash
node scripts/evaluate-corpus.ts
```

Evaluates every corpus workbook end to end and rewrites `docs/evaluation/`. It takes about 10 minutes; add
`--no-deploy` for analysis only.

```bash
npx feltkit build
```

Builds SI itself, for the FeltKit server target; see REPORT.md for why SI is not packaged as an AppBoundry artifact.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `SI_DEPLOY_ROOT` | `.feltkit/si-apps` | Where SI keeps, per project, the generated sources and artifacts, plus the applications' own AppBoundry state. |
| `SI_APPBOUNDRY_HOST` | `local AppBoundry runtime (this host)` | The label recorded with each deployment. |
