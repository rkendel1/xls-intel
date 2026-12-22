/**
 * The factory: from an approved specification to a running, verified application on the AppBoundry runtime.
 * Each step returns evidence (commands, exit codes, digests, runtime status) that is recorded with the generation.
 * Deterministic throughout; no model is involved.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GOOGLE_KEPT } from "../engine/google.ts";
import type { MigrationPlan } from "../engine/migrate.ts";
import type { ProcessSpec } from "../engine/spec.ts";
import { forPlatform, generate, runtimeSpec, type Generated } from "./generate.ts";
import { Computer, type Rec } from "../engine/runtime.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FELTKIT = join(ROOT, "node_modules", "@feltdb", "feltkit", "bin", "feltkit.js");
const TSC = join(ROOT, "node_modules", "typescript", "bin", "tsc");
const APPBOUNDRY = join(ROOT, "node_modules", "@appport", "appboundry", "package.json");
export const GENERATOR = `spreadsheet-intelligence-factory/5 (feltkit ${version("@feltdb/feltkit")}, appboundry ${version("@appport/appboundry")})`;

function version(pkg: string) { try { return JSON.parse(readFileSync(join(ROOT, "node_modules", pkg, "package.json"), "utf8")).version; } catch { return "missing"; } }
function appboundryBin(): string {
  const pkg = JSON.parse(readFileSync(APPBOUNDRY, "utf8"));
  const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin.appboundry;
  return join(dirname(APPBOUNDRY), bin);
}

/** The child environment: never the ambient Managed FeltDB settings (a generated app's state is its own). */
function childEnv(extra: Record<string, string> = {}) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(VITE_)?FELTDB_/.test(k) && !/^FELTKIT_(STATE_DIR|PORT)$/.test(k)) env[k] = v;
  return { ...env, NO_COLOR: "1", FELTKIT_NO_BROWSER: "1", ...extra };
}

export interface StepEvidence { step: string; command: string; exitCode: number; ms: number; output: string }

function run(step: string, args: string[], cwd: string, timeoutMs = 300_000): StepEvidence {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, args, { cwd, env: childEnv(), encoding: "utf8", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`.replace(/(ab[so]_[A-Za-z0-9_-]{20,})/g, "[token]");
  return { step, command: ["node", ...args.map((a) => a.replace(ROOT, "<si>"))].join(" "), exitCode: r.status ?? (r.signal ? 128 : 1), ms: Date.now() - t0, output: output.slice(-20_000) };
}

export function writeProject(gen: Generated, dir: string) {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const f of gen.files) { mkdirSync(dirname(join(dir, f.path)), { recursive: true }); writeFileSync(join(dir, f.path), f.content); }
  // The generated app's dependencies are the exact versions Spreadsheet Intelligence runs (package.json pins them);
  // here they are linked rather than downloaded again.
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "dir");
}

export interface BuildResult { ok: boolean; artifact?: string; manifestSha256?: string; moduleSha256?: string; evidence: StepEvidence[] }

/** Builds the AppBoundry artifact, after checking the generated source type-checks: the customer keeps this source. */
export function build(dir: string, appName: string): BuildResult {
  const evidence = [run("typecheck", [TSC, "--noEmit", "-p", "."], dir)];
  if (evidence[0].exitCode !== 0) return { ok: false, evidence };
  evidence.push(run("build", [FELTKIT, "build", "--target", "appboundry"], dir));
  const artifact = join(dir, `${appName}.app`);
  if (evidence[1].exitCode !== 0 || !existsSync(join(artifact, "manifest.json"))) return { ok: false, evidence };
  const manifest = readFileSync(join(artifact, "manifest.json"));
  const module = readFileSync(join(artifact, "module.wasm"));
  return { ok: true, artifact, manifestSha256: createHash("sha256").update(manifest).digest("hex"), moduleSha256: createHash("sha256").update(module).digest("hex"), evidence };
}

export interface TestResult { ok: boolean; passed: number; failed: number; tests: { name: string; ok: boolean }[]; evidence: StepEvidence }

/** The generated application's own behaviour tests, run against its built artifact in FeltKit's artifact host. */
export function testArtifact(dir: string): TestResult {
  const ev = run("artifact-tests", [FELTKIT, "test"], dir, 600_000);
  const tests = [...ev.output.matchAll(/^\s*(✔|✖)\s+(.+?)\s+\(\d/gm)].map((m) => ({ name: m[2], ok: m[1] === "✔" }));
  const passed = Number(/ℹ pass (\d+)/.exec(ev.output)?.[1] ?? tests.filter((t) => t.ok).length);
  const failed = Number(/ℹ fail (\d+)/.exec(ev.output)?.[1] ?? tests.filter((t) => !t.ok).length);
  return { ok: ev.exitCode === 0 && failed === 0 && passed > 0, passed, failed, tests, evidence: ev };
}

export async function freePort(): Promise<number> {
  return new Promise((res, rej) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); s.on("error", rej); });
}

export interface Deployment {
  url: string;
  port: number;
  pid: number;
  stateDir: string;
  artifact: string;
  logFile: string;
  operator: string;
  verifierToken: string;
  ownerToken: string;
  status: Record<string, unknown>;
  evidence: StepEvidence[];
}

function ab(args: string[], cwd: string, step: string) { return run(step, [appboundryBin(), ...args], cwd, 120_000); }

/**
 * Install the artifact on an AppBoundry runtime with its own state, in production mode (sessions only from the
 * operator), and start it as a process of its own: it keeps running whether or not Spreadsheet Intelligence does.
 * `stateDir` already holding an installation (a new version of the same application) keeps its data.
 */
export async function deploy(artifact: string, stateDir: string, opts: { port?: number; owner: string } ): Promise<Deployment> {
  const cwd = dirname(stateDir);
  mkdirSync(cwd, { recursive: true });
  const evidence: StepEvidence[] = [];
  const fresh = !existsSync(join(stateDir));
  if (fresh) {
    const b = ab(["admin", "bootstrap", "--operator", "spreadsheet-intelligence", "--state", stateDir, "--artifact", artifact], cwd, "bootstrap");
    evidence.push(b);
    if (b.exitCode !== 0) throw Object.assign(new Error("AppBoundry bootstrap failed"), { evidence });
    for (const [id, role] of [["si-verifier", "viewer"], [opts.owner, "owner"]] as const) {
      const u = ab(["admin", "users", "add", id, "--role", role, "--state", stateDir], cwd, `user:${id}`);
      evidence.push(u);
      if (u.exitCode !== 0) throw Object.assign(new Error(`Adding ${id} failed`), { evidence });
    }
  }
  const issue = (user: string) => {
    const r = spawnSync(process.execPath, [appboundryBin(), "admin", "sessions", "issue", "--user", user, "--ttl", "30d", "--state", stateDir, "--json"], { cwd, env: childEnv(), encoding: "utf8" });
    evidence.push({ step: `session:${user}`, command: `appboundry admin sessions issue --user ${user}`, exitCode: r.status ?? 1, ms: 0, output: (r.stderr ?? "").slice(-2000) });
    if (r.status !== 0) throw Object.assign(new Error(`Issuing a session for ${user} failed`), { evidence });
    return JSON.parse(r.stdout).token as string;
  };
  const verifierToken = issue("si-verifier");
  const ownerToken = issue(opts.owner);
  const port = opts.port ?? (await freePort());
  const logFile = join(cwd, `runtime-${Date.now()}.log`);
  const fd = openSync(logFile, "a");
  const child = spawn(process.execPath, [appboundryBin(), "run", artifact, "--state", stateDir, "--environment", "production", "--port", String(port), "--bind", "127.0.0.1"], { cwd, env: childEnv(), detached: true, stdio: ["ignore", fd, fd] });
  child.unref();
  closeSync(fd);
  const url = `http://127.0.0.1:${port}`;
  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < 60_000) {
    try { const r = await fetch(`${url}/api/query/meta:about`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"args":{}}' }); if (r.ok) { up = true; break; } } catch { /* starting */ }
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  const log = readFileSync(logFile, "utf8");
  evidence.push({ step: "run", command: `appboundry run ${artifact.replace(ROOT, "<si>")} --environment production --port ${port}`, exitCode: up ? 0 : 1, ms: Date.now() - t0, output: log.slice(-8000) });
  if (!up) { try { process.kill(-child.pid!); } catch { /* gone */ } throw Object.assign(new Error("The application did not start on AppBoundry"), { evidence }); }
  const st = spawnSync(process.execPath, [appboundryBin(), "admin", "status", "--state", stateDir, "--json"], { cwd, env: childEnv(), encoding: "utf8" });
  const status = st.status === 0 ? JSON.parse(st.stdout) : { error: st.stderr };
  evidence.push({ step: "status", command: "appboundry admin status --json", exitCode: st.status ?? 1, ms: 0, output: st.stdout.slice(0, 6000) });
  return { url, port, pid: child.pid!, stateDir, artifact, logFile, operator: "spreadsheet-intelligence", verifierToken, ownerToken, status, evidence };
}

export function stop(pid: number) {
  try { process.kill(-pid, "SIGTERM"); return true; } catch { try { process.kill(pid, "SIGTERM"); return true; } catch { return false; } }
}
export function alive(pid: number) { try { process.kill(pid, 0); return true; } catch { return false; } }

export async function call(url: string, token: string, kind: "query" | "mutation", name: string, args: unknown = {}): Promise<any> {
  const r = await fetch(`${url}/api/${kind}/${encodeURIComponent(name)}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ args }) });
  const body = await r.json().catch(() => ({}));
  if (!body.ok) throw Object.assign(new Error(body.error?.message ?? `HTTP ${r.status}`), { code: body.error?.code, status: r.status });
  return body.value;
}

/** Load the workbook's records through the application's own import function, as its owner. Idempotent. */
export async function migrate(dep: { url: string; ownerToken: string }, spec: ProcessSpec, plan: MigrationPlan) {
  spec = forPlatform(spec);
  const out: { entity: string; added: number; skipped: number }[] = [];
  for (const e of spec.entities) {
    const rows = plan.records.filter((r) => r.entity === e.name).map((r) => ({ sourceRow: r.sourceRow, flags: r.flags, values: r.values }));
    let added = 0, skipped = 0;
    for (let i = 0; i < rows.length; i += 200) {
      const r = await call(dep.url, dep.ownerToken, "mutation", `${e.collection}:importRows`, { rows: rows.slice(i, i + 200) });
      added += r.added; skipped += r.skipped;
    }
    out.push({ entity: e.name, added, skipped });
  }
  return out;
}

export interface VerificationItem { kind: "calculation" | "report" | "migration" | "behaviour" | "runtime"; subject: string; ref?: string; status: "verified" | "partial" | "unverified" | "difference" | "approved-change"; expected?: unknown; actual?: unknown; note?: string }
export interface VerificationReport { ok: boolean; critical: string[]; summary: Record<VerificationItem["status"], number>; items: VerificationItem[]; at: number; url: string }

const near = (a: unknown, b: unknown) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)) : (a ?? "") === (b ?? "") || JSON.stringify(a) === JSON.stringify(b));

/**
 * Behavioural verification against the running application, over HTTP, as a read-only verifier: every migrated
 * record's calculated fields and every report figure compared with the workbook's own values.
 */
export async function verify(dep: { url: string; verifierToken: string; status?: Record<string, unknown> }, spec: ProcessSpec, plan: MigrationPlan, tests?: TestResult): Promise<VerificationReport> {
  spec = forPlatform(spec);
  const items: VerificationItem[] = [];
  const critical: string[] = [];
  const about = await call(dep.url, dep.verifierToken, "query", "meta:about");
  items.push({ kind: "runtime", subject: "Application answers on AppBoundry", status: "verified", actual: { url: dep.url, specVersion: about.specVersion, specDigest: about.specDigest }, note: `module sha256 ${String((dep.status as any)?.artifact?.moduleSha256 ?? "?").slice(0, 16)}…, environment ${(dep.status as any)?.state?.environment ?? "?"}` });
  // The application's current records and settings, read back over HTTP.
  const rowsBy: Record<string, any[]> = {};
  for (const e of spec.entities) rowsBy[e.name] = await call(dep.url, dep.verifierToken, "query", `${e.collection}:list`);
  const settings: any[] = await call(dep.url, dep.verifierToken, "query", "settings:list");
  // What the approved specification computes for exactly those inputs (the engine, independently of the app).
  const inputsOnly: Record<string, Rec[]> = {};
  for (const e of spec.entities) inputsOnly[e.name] = rowsBy[e.name].map((r) => { const o: Rec = { id: r.id }; for (const f of e.fields) if (!f.calc) o[f.name] = r[f.name]; for (const f of e.fields) if (f.overridable) { o[`${f.name}Override`] = r[`${f.name}Override`]; } return o; });
  const engine = new Computer(runtimeSpec(spec) as any, inputsOnly, Object.fromEntries(settings.map((p) => [p.name, p.value])), Date.now());
  const changedRules = spec.changeRequests.length > 0;
  for (const e of spec.entities) {
    const rows = rowsBy[e.name];
    const expected = plan.records.filter((r) => r.entity === e.name).length;
    const migrated = rows.filter((r) => r.sourceRow).length;
    const st = migrated === expected ? "verified" : "difference";
    items.push({ kind: "migration", subject: `${e.label}: ${migrated} of ${expected} workbook rows present`, status: st, expected, actual: migrated });
    if (st !== "verified") critical.push(`${e.label}: ${migrated} migrated records, expected ${expected}`);
    for (const r of plan.records.filter((r) => r.entity === e.name && r.flags.length)) items.push({ kind: "migration", subject: `${e.label} ${r.sourceRow}: ${r.flags.join("; ")}`, ref: r.sourceRow, status: "approved-change", note: "migrated as the approved assumptions say" });
    // Specification fidelity: every record, every calculated field, as the engine computes it.
    let specChecked = 0, specDiff = 0;
    for (const row of rows) {
      const input = inputsOnly[e.name].find((x) => x.id === row.id)!;
      for (const f of e.fields.filter((f) => f.calc)) {
        const want = engine.value(e.name, input, f.name);
        specChecked++;
        if (!f.calc!.volatile && !near(row[f.name], want)) { specDiff++; critical.push(`${e.label} ${row[e.idField ?? "id"]} ${f.label}: the specification computes ${JSON.stringify(want)}, the application ${JSON.stringify(row[f.name])}`); }
      }
    }
    items.push({ kind: "calculation", subject: `${e.label}: application computes what the approved specification computes (${specChecked} values, ${rows.length} records)`, status: specDiff ? "difference" : "verified", note: "independent evaluation by Spreadsheet Intelligence's engine over the application's current records" });
    // Workbook fidelity: migrated, unedited records against the values the workbook holds.
    for (const x of plan.expectations.filter((x) => x.entity === e.name)) {
      const row = rows.find((r) => String(r[e.idField ?? "sourceRow"]) === x.key);
      const actual = row?.[x.field];
      const label = `${e.label} ${x.key} ${x.field}`;
      if (!row) { items.push({ kind: "calculation", subject: label, ref: x.ref, status: "unverified", expected: x.workbook, note: "record not found" }); critical.push(`${label}: record missing`); continue; }
      if (x.volatile) { items.push({ kind: "calculation", subject: label, ref: x.ref, status: "partial", expected: x.workbook, actual, note: "depends on today's date: the workbook's value was true on the day it was saved; the formula is the same" }); continue; }
      if (near(actual, x.workbook)) { items.push({ kind: "calculation", subject: label, ref: x.ref, status: x.overridden ? "approved-change" : "verified", expected: x.workbook, actual, ...(x.overridden ? { note: "kept as a recorded override" } : {}) }); continue; }
      if (x.overridden) { items.push({ kind: "calculation", subject: label, ref: x.ref, status: "approved-change", expected: x.workbook, actual, note: "the typed value is recalculated by the rule, as decided" }); continue; }
      const edited = row.revision > 1;
      const input = inputsOnly[e.name].find((i) => i.id === row.id)!;
      const matchesSpec = near(actual, engine.value(e.name, input, x.field));
      if (x.savedError && !edited && near(actual, x.savedError.recomputed)) { items.push({ kind: "calculation", subject: label, ref: x.ref, status: "difference", expected: x.workbook, actual, note: savedErrorNote(x.workbook, x.savedError.recomputed) }); continue; }
      if (matchesSpec && x.inputConverted && !edited) { items.push({ kind: "calculation", subject: label, ref: x.ref, status: "difference", expected: x.workbook, actual, note: `needs your review: migration converted ${x.inputConverted.join(", ")} from text, and the workbook computed with the text; the application applies the approved rule to the converted value` }); continue; }
      if (matchesSpec && (edited || changedRules)) { items.push({ kind: "calculation", subject: label, ref: x.ref, status: "approved-change", expected: x.workbook, actual, note: edited ? "the record was edited in the application since migration" : "an approved change request changes this rule or its inputs" }); continue; }
      items.push({ kind: "calculation", subject: label, ref: x.ref, status: "difference", expected: x.workbook, actual });
      critical.push(`${label} (${x.ref}): workbook ${JSON.stringify(x.workbook)}, application ${JSON.stringify(actual)}`);
    }
  }
  for (const r of spec.reports) {
    const out = await call(dep.url, dep.verifierToken, "query", "reports:run", { name: r.name });
    for (const x of plan.reportExpectations.filter((x) => x.report === r.name)) {
      const got = x.metric === "value" ? out.outputs.find((o: any) => o.label === x.label)?.value : out.rows.find((row: any) => row.label === x.label)?.metrics[x.metric];
      const ok = near(got, x.workbook);
      const metricExpr = x.metric === "value" ? r.outputs.find((o) => o.label === x.label)?.expr : r.rows.find((row) => row.label === x.label)?.metrics.find((m) => m.name === x.metric)?.expr;
      const specValue = metricExpr ? engine.evaluate(metricExpr as any) : undefined;
      if (x.volatile) { items.push({ kind: "report", subject: `${r.label}: ${x.label}${x.metric === "value" ? "" : ` ${x.metric}`}`, ref: x.ref, status: "partial", expected: x.workbook, actual: got, note: "depends on today's date: the workbook's value was true on the day it was saved; the formula is the same" }); continue; }
      const status = ok ? "verified" : near(got, specValue) && (changedRules || Object.values(rowsBy).some((rs) => rs.some((row) => row.revision > 1 || !row.sourceRow))) ? "approved-change" : "difference";
      const savedError = status === "difference" && x.savedError && near(got, x.savedError.recomputed);
      const explained = savedError || (status === "difference" && x.inputConverted && near(got, specValue));
      items.push({ kind: "report", subject: `${r.label}: ${x.label}${x.metric === "value" ? "" : ` ${x.metric}`}`, ref: x.ref, status, expected: x.workbook, actual: got, ...(status === "approved-change" ? { note: "matches the specification for the application's current records" } : savedError ? { note: savedErrorNote(x.workbook, x.savedError!.recomputed) } : explained ? { note: `needs your review: migration converted ${x.inputConverted!.join(", ")} from text, and the workbook computed with the text` } : {}) });
      if (status === "difference" && !explained) critical.push(`${r.label} ${x.label} (${x.ref}): workbook ${JSON.stringify(x.workbook)}, application ${JSON.stringify(got)}`);
    }
  }
  if (tests) for (const t of tests.tests) items.push({ kind: "behaviour", subject: t.name, status: t.ok ? "verified" : "difference", note: "generated behaviour test, run against the artifact" });
  if (tests && !tests.ok) critical.push(`Behaviour tests: ${tests.failed} failed`);
  for (const a of spec.assumptions) if (a.resolution === GOOGLE_KEPT) {
    items.push({ kind: "calculation", subject: a.question.replace(/, which SI cannot compute\..*$/s, ""), status: "unverified", note: "a Google Sheets formula: its values were brought over as Google showed them, and the application does not recalculate them" });
  }
  items.push({ kind: "behaviour", subject: "Who may do what in your business (roles were assumed, not observed)", status: "unverified", note: "the workbook holds no users; owner/editor/viewer were approved as an assumption" });
  const summary = { verified: 0, partial: 0, unverified: 0, difference: 0, "approved-change": 0 } as VerificationReport["summary"];
  for (const i of items) summary[i.status]++;
  return { ok: critical.length === 0, critical, summary, items, at: Date.now(), url: dep.url };
}

const savedErrorNote = (saved: unknown, recomputed: unknown) => `needs your review: the file's saved value is ${JSON.stringify(saved)} (the program that last saved it could not compute this formula); recomputing the workbook's own formula gives ${JSON.stringify(recomputed)}, and so does the application`;

/** AppBoundry's own backup of a running installation, restored into a staging state with a new artifact. */
export function stage(stateDir: string, stagingDir: string, artifact: string): StepEvidence[] {
  const cwd = dirname(stateDir);
  const backup = join(cwd, `backup-${Date.now()}.ndjson`);
  const ev = [ab(["admin", "export", "--out", backup, "--state", stateDir], cwd, "export")];
  if (ev[0].exitCode !== 0) return ev;
  if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true });
  ev.push(ab(["admin", "restore", "--from", backup, "--state", stagingDir, "--artifact", artifact], cwd, "restore"));
  rmSync(backup, { force: true }); // a copy of customer data: kept no longer than the restore needs it
  return ev;
}

/**
 * A session for a person in a running application: added as `role` if they are not a user of it yet (AppBoundry's
 * own admin commands), then issued a session. The token is returned to the caller and never stored by SI.
 */
export function issueSession(stateDir: string, user: string, role = "owner"): { token: string; evidence: StepEvidence[] } {
  const cwd = dirname(stateDir);
  const evidence: StepEvidence[] = [];
  const list = spawnSync(process.execPath, [appboundryBin(), "admin", "users", "list", "--state", stateDir, "--json"], { cwd, env: childEnv(), encoding: "utf8" });
  const known = list.status === 0 && JSON.stringify(JSON.parse(list.stdout)).includes(`"${user}"`);
  if (!known) {
    const add = ab(["admin", "users", "add", user, "--role", role, "--state", stateDir], cwd, `user:${user}`);
    evidence.push(add);
    if (add.exitCode !== 0) throw Object.assign(new Error(`Adding ${user} to the application failed`), { evidence });
  }
  const r = spawnSync(process.execPath, [appboundryBin(), "admin", "sessions", "issue", "--user", user, "--ttl", "30d", "--state", stateDir, "--json"], { cwd, env: childEnv(), encoding: "utf8" });
  evidence.push({ step: `session:${user}`, command: `appboundry admin sessions issue --user ${user}`, exitCode: r.status ?? 1, ms: 0, output: (r.stderr ?? "").slice(-2000) });
  if (r.status !== 0) throw Object.assign(new Error(`Issuing a session for ${user} failed`), { evidence });
  return { token: JSON.parse(r.stdout).token as string, evidence };
}

export { generate };
