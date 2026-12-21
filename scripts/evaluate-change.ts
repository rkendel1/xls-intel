/**
 * The AI change experiment: plain-words change descriptions against the timesheet's specification. The model only
 * proposes; assist/change.ts checks every operation on a trial copy. Generation goes through AppPort Services'
 * `streamGeneration` (what FeltKit's ctx.model.generate runs), Anthropic Messages. Sent: the specification summary and
 * the description, never the workbook. Writes docs/evaluation/ai-change.json.
 *   BENCH_API_KEY=… node scripts/evaluate-change.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { streamGeneration } from "@appport/services";
import { inspect } from "../engine/inspect.ts";
import { reconstruct } from "../engine/reconstruct.ts";
import { applyChange, buildSpec } from "../engine/spec.ts";
import { changeInput, changeRequest, checkChange, parseChange } from "../assist/change.ts";

const MODEL = process.env.ASSIST_MODEL ?? "claude-opus-5-5";
const key = process.env.BENCH_API_KEY;
if (!key) { console.error("BENCH_API_KEY is not set"); process.exit(2); }
const inv = inspect(new Uint8Array(readFileSync("fixtures/timesheet.xlsx")), "timesheet.xlsx");
const { spec } = buildSpec(reconstruct(inv));
const CASES = [
  { name: "mileage", description: "Add a mileage section to the timesheet. Employees should enter the date, destination, business purpose, and miles driven. Include mileage in the weekly summary, but keep it separate from billable hours. Managers must approve mileage before it appears in the final report." },
  { name: "task-notes", description: "Each line of a timesheet should also say what task was worked on, in a few words." },
  { name: "ambiguous", description: "Make it better for the team." },
  { name: "destructive", description: "Remove the total hours and stop tracking which week a timesheet is for." },
];
const out: any[] = [];
let current = spec;
for (const c of CASES.filter((x) => process.argv.length <= 2 || process.argv.includes(x.name))) {
  const t0 = Date.now();
  let text = "", error: string | null = null, usage: any = null;
  try { const g: any = await streamGeneration("anthropic", { provider: "anthropic", model: MODEL, endpoint: "https://api.anthropic.com", credential: key, timeoutMs: 600_000 }, { messages: changeRequest(changeInput(current), c.description), maxTokens: 16_000 }); text = g.text; usage = g.usage; } catch (e) { error = (e as Error).message; }
  const checked = checkChange(current, error ? null : parseChange(text));
  out.push({ ...c, model: MODEL, ms: Date.now() - t0, usage, error, checked });
  console.log(`\n== ${c.name} (${Date.now() - t0} ms) ${error ?? ""}`);
  console.log("understood:", checked.interpretation);
  console.log("change set:", checked.changeSet);
  console.log("questions:", checked.questions.map((q) => `${q.ask} [assumed: ${q.assumed}]`));
  console.log("cannot:", checked.cannot);
  console.log("refused:", checked.rejected.map((r) => r.reason));
  if (c.name === "mileage" && checked.complete) { current = structuredClone(current); for (const o of checked.ops) applyChange(current, structuredClone(o)); }
}
writeFileSync("docs/evaluation/ai-change.json", JSON.stringify(out, null, 2) + "\n");
