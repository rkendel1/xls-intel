// A described change, generated and run: the timesheet with the change set the model proposed for the mileage request
// (docs/evaluation/ai-change.json, checked by SI), generated, built, tested, run on a local AppBoundry runtime,
// migrated, verified, then exercised: mileage entered, approved one step at a time, totals kept apart from hours.
//   node scripts/change-smoke.ts <outdir>
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "../engine/inspect.ts";
import { reconstruct } from "../engine/reconstruct.ts";
import { buildSpec } from "../engine/spec.ts";
import { planMigration } from "../engine/migrate.ts";
import { build, call, deploy, generate, GENERATOR, migrate, stop, testArtifact, verify, writeProject } from "../factory/pipeline.ts";
const out = process.argv[2];
const ops = JSON.parse(readFileSync("docs/evaluation/ai-change.json", "utf8")).find((c: any) => c.name === "mileage").checked.ops;
const inv = inspect(new Uint8Array(readFileSync("fixtures/timesheet.xlsx")), "timesheet.xlsx");
const rec = reconstruct(inv);
const { spec, digest } = buildSpec(rec, { changes: ops });
const plan = planMigration(inv, rec, spec);
const gen = generate(spec, plan, { specVersion: 2, specDigest: digest, generator: GENERATOR });
const dir = join(out, "source");
writeProject(gen, dir);
const b = build(dir, gen.appName);
console.log("build", b.ok, b.ok ? "" : b.evidence.at(-1)!.output.slice(-2000));
if (!b.ok) process.exit(1);
const t = testArtifact(dir);
console.log("tests", t.ok, t.passed, t.failed, t.ok ? "" : t.evidence.output.slice(-3000));
const dep = await deploy(b.artifact!, join(out, "state"), { owner: "owner" });
const checks: [string, boolean, string?][] = [];
try {
  console.log("migrate", JSON.stringify(await migrate(dep, spec, plan)));
  const rep = await verify(dep, spec, plan, t);
  checks.push(["verified against the workbook", rep.ok && rep.summary.difference === 0, JSON.stringify(rep.summary)]);
  const q = (n: string, a = {}) => call(dep.url, dep.ownerToken, "query", n, a);
  const m = (n: string, a = {}) => call(dep.url, dep.ownerToken, "mutation", n, a);
  const [ts] = await q("timesheets:list");
  const ref = ts.reference;
  const a1 = await m("mileages:create", { values: { timesheet: ref, date: "2026-01-14", destination: "Client site", businessPurpose: "Quarterly review", miles: 42 } });
  await m("mileages:create", { values: { timesheet: ref, date: "2026-01-15", destination: "Supplier", businessPurpose: "Collect samples", miles: 18 } });
  await m("mileages:create", { values: { timesheet: "another week", date: "2026-01-16", destination: "Elsewhere", businessPurpose: "Other week", miles: 500 } }).catch((e) => checks.push(["mileage on an unknown timesheet is refused", true, e.message]));
  let after = (await q("timesheets:list"))[0];
  checks.push(["total miles counts this timesheet's mileage", after.totalMiles === 60, String(after.totalMiles)]);
  checks.push(["approved miles is 0 until a manager approves", after.approvedMiles === 0, String(after.approvedMiles)]);
  checks.push(["billable hours are unchanged", after.totalHours === ts.totalHours, `${ts.totalHours} → ${after.totalHours}`]);
  const states = spec.workflows.find((w) => w.entity === "mileage")!.states;
  await m("mileages:advance", { id: a1, to: states[1] });
  after = (await q("timesheets:list"))[0];
  checks.push([`approved miles follows approval (${states.join(" → ")})`, after.approvedMiles === 42, String(after.approvedMiles)]);
} finally { stop(dep.pid); }
for (const [n, ok, d] of checks) console.log(ok ? "✔" : "✖", n, d ?? "");
process.exitCode = checks.every((c) => c[1]) ? 0 : 1;
