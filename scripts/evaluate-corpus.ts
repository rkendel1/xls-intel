/**
 * Scores Spreadsheet Intelligence against an independently written corpus (corpus/*.xlsx + *.expected.json), then runs
 * each workbook through the whole factory: generate, type-check, build, test, deploy on AppBoundry, migrate, verify.
 *
 *   node scripts/evaluate-corpus.ts [--no-deploy] [slug …]      (FELTDB_* unset)
 *
 * Writes docs/evaluation/results.json, docs/evaluation/<slug>.md and docs/evaluation/compatibility-matrix.md.
 * The answer keys were written by someone who did not read the engine; the workbooks are scored as they are, never
 * edited. Matching rules are deterministic and stated in each report, so a score can be checked by hand.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "../engine/inspect.ts";
import { reconstruct } from "../engine/reconstruct.ts";
import { buildSpec } from "../engine/spec.ts";
import { planMigration } from "../engine/migrate.ts";
import type { Inventory } from "../engine/types.ts";
import type { Reconstruction, EntityModel } from "../engine/model.ts";
import { build, deploy, generate, GENERATOR, migrate, stop, testArtifact, verify, writeProject } from "../factory/pipeline.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "docs", "evaluation");
const args = process.argv.slice(2);
const NO_DEPLOY = args.includes("--no-deploy");
const SLUGS = args.filter((a) => !a.startsWith("--"));
const ALL = ["job-costing", "inventory-purchasing", "service-scheduling", "sales-commission", "ar-payments"];
const WORK = join(ROOT, ".feltkit", "evaluation");

// ---- Cell and range arithmetic ----------------------------------------------------------------------------------
const colNum = (s: string) => [...s.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
type Box = { sheet: string; c1: number; r1: number; c2: number; r2: number };
/** "Sheet!A1", "Sheet!A1:B5", "Sheet!G:G", "Sheet!F", "Sheet!12:12" → a box; whole rows/columns are unbounded. */
function box(loc: string, defaultSheet = ""): Box | null {
  const m = /^(?:'?(.+?)'?!)?(.+)$/.exec(loc.trim());
  if (!m) return null;
  const sheet = m[1] ?? defaultSheet;
  const parts = m[2].replace(/\$/g, "").split(":");
  const one = (p: string) => {
    const a = /^([A-Z]+)?(\d+)?$/i.exec(p);
    if (!a) return null;
    return { c: a[1] ? colNum(a[1]) : null, r: a[2] ? Number(a[2]) : null };
  };
  const a = one(parts[0]), b = one(parts[1] ?? parts[0]);
  if (!a || !b) return null;
  return { sheet, c1: a.c ?? 1, c2: b.c ?? 16384, r1: a.r ?? 1, r2: b.r ?? 1048576 };
}
const overlaps = (x: Box, y: Box) => x.sheet.toLowerCase() === y.sheet.toLowerCase() && x.c1 <= y.c2 && y.c1 <= x.c2 && x.r1 <= y.r2 && y.r1 <= x.r2;
const AGREES = "recomputes to the cached value";
const AGREES_AS_OF = "date-dependent; recomputes to the cached value as of the file's save date";
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9%$]/g, "");

// ---- Scoring ---------------------------------------------------------------------------------------------------------
type Key = any;
interface Scored { expected: number; found: number; items: { what: string; ok: boolean | "partial"; detail: string }[] }
const scored = (items: Scored["items"]): Scored => ({ expected: items.length, found: items.filter((i) => i.ok === true).length, items });

function entityMap(key: Key, rec: Reconstruction) {
  const byKey = new Map<string, EntityModel | undefined>();
  const used = new Set<EntityModel>();
  for (const e of key.entities) {
    const hit = rec.model.entities.find((m) => !used.has(m) && m.source.sheet.toLowerCase() === e.sheet.toLowerCase() && Math.abs(m.source.headerRow - e.headerRow) <= 1);
    if (hit) used.add(hit);
    byKey.set(e.name, hit);
  }
  return { byKey, extra: rec.model.entities.filter((m) => !used.has(m)) };
}
const fieldOf = (e: EntityModel | undefined, header: string) => e?.fields.find((f) => norm(f.source.header) === norm(header) || norm(f.label) === norm(header));

function score(key: Key, inv: Inventory, rec: Reconstruction) {
  const { byKey, extra } = entityMap(key, rec);
  const entities = scored(key.entities.map((e: any) => {
    const m = byKey.get(e.name);
    return { what: `${e.name} (${e.sheet}, header row ${e.headerRow}, ${e.records} records)`, ok: m ? (m.rowCount === e.records ? true : "partial") : false, detail: m ? `found as "${m.name}", ${m.rowCount} rows${m.rowCount === e.records ? "" : ` (key says ${e.records})`}` : "not found" };
  }));
  const entityFalsePositives = extra.map((m) => `${m.name} (${m.source.sheet} ${m.source.range}, ${m.rowCount} rows)`);

  const relationships = scored(key.relationships.map((r: any) => {
    const [fe, ff] = r.from.split(/\.(.+)/);
    const [te, tf] = r.to.split(/\.(.+)/);
    const from = byKey.get(fe) ?? rec.model.entities.find((m) => norm(m.source.sheet) === norm(fe));
    const to = byKey.get(te);
    const f = fieldOf(from, ff);
    const ok = Boolean(f?.reference && to && f.reference.entity === to.name);
    const exact = ok && norm(to!.fields.find((x) => x.name === f!.reference!.field)?.source.header ?? "") === norm(tf);
    return { what: `${r.from} → ${r.to}`, ok: exact ? true : ok ? "partial" : false, detail: !from ? "source entity not found" : !f ? `no field "${ff}" on ${from.name}` : !f.reference ? `${from.name}.${f.name} not recognised as a reference` : `${from.name}.${f.name} → ${f.reference.entity}.${f.reference.field}${to && f.reference.entity !== to.name ? ` (expected ${to.name})` : ""}` };
  }));

  const mismatched = new Map(inv.recompute.mismatched.map((m) => [`${m.sheet}!${m.ref}`.toLowerCase(), m]));
  const unsupported = new Map(inv.recompute.unsupported.map((u) => [`${u.sheet}!${u.ref}`.toLowerCase(), u.fn]));
  const formulaAt = new Map(inv.formulas.map((f) => [`${f.sheet}!${f.ref}`.toLowerCase(), f]));
  const volatile = new Set(inv.recompute.volatile.map((v) => `${v.sheet}!${v.ref}`.toLowerCase()));
  /** Exactly one of: agrees, differs, not evaluated (unsupported function), not parsed, volatile (not compared). */
  const cellStatus = (k: string) => {
    const fx = formulaAt.get(k), mm = mismatched.get(k), un = unsupported.get(k);
    if (!fx) return "no formula read there";
    if (fx.parseError) return `not parsed (${fx.parseError.replace(/ at \d+$/, "")})`;
    if (un) return `not evaluated (${un} unsupported)`;
    if (volatile.has(k)) { const d = inv.recompute.asOfSave?.differ.find((x) => `${x.sheet}!${x.ref}`.toLowerCase() === k); return inv.recompute.asOfSave ? (d ? `date-dependent; differs as of the save date (cached ${JSON.stringify(d.cached)}, computed ${JSON.stringify(d.computed)})` : AGREES_AS_OF) : "date-dependent; not compared"; }
    if (mm) return `differs: cached ${JSON.stringify(mm.cached)}, computed ${JSON.stringify(mm.computed)}`;
    return AGREES;
  };
  const reportRefs = new Set(rec.model.reports.flatMap((r) => [...r.outputs.map((o) => o.ref), ...r.rows.flatMap((x) => x.metrics.map((mm) => mm.ref))]).map((x) => x.toLowerCase()));
  const calculations = scored(key.calculations.map((c: any) => {
    const k = `${c.sheet}!${c.cell}`.toLowerCase();
    const fx = formulaAt.get(k);
    const mm = mismatched.get(k);
    const un = unsupported.get(k);
    const recomputed = cellStatus(k);
    const ent = rec.model.entities.find((m) => m.source.sheet.toLowerCase() === c.sheet.toLowerCase() && c.column && fieldOf(m, c.column)?.calc);
    const modelled = ent ? `rule on ${ent.name}.${fieldOf(ent, c.column)!.name}` : reportRefs.has(k) || [...reportRefs].some((r) => r.endsWith(`!${c.cell}`.toLowerCase()) || r === c.cell.toLowerCase()) ? "report output" : "not modelled";
    const agree = recomputed === AGREES || recomputed === AGREES_AS_OF;
    void mm; void un;
    return { what: `${c.sheet}!${c.cell} ${c.column ?? ""}`.trim(), ok: agree && modelled !== "not modelled" ? true : agree || modelled !== "not modelled" ? "partial" : false, detail: `${recomputed}; ${modelled}` };
  }));

  const parameters = scored(key.parameters.map((p: any) => {
    const b = box(p.location);
    const hit = rec.model.parameters.find((x) => (p.namedRange && x.source.definedName?.toLowerCase() === String(p.namedRange).toLowerCase()) || (b && x.source.sheet.toLowerCase() === b.sheet.toLowerCase() && box(x.source.ref, x.source.sheet) && overlaps(b, box(x.source.ref, x.source.sheet)!)));
    return { what: `${p.name} (${p.location}${p.namedRange ? `, ${p.namedRange}` : ""})`, ok: Boolean(hit), detail: hit ? `found as ${hit.name} = ${JSON.stringify(hit.value)}` : "not found" };
  }));

  const workflows = scored(key.workflows.map((w: any) => {
    const derived = /derived/i.test(`${w.entity} ${w.field} ${w.note ?? ""}`);
    const ent = byKey.get(w.entity);
    const hit = rec.model.workflows.find((x) => ent && x.entity === ent.name && norm(fieldOf(ent, w.field)?.name ?? "#") === norm(x.field));
    const states = hit ? hit.states.filter((s) => w.states.includes(s)).length : 0;
    return { what: `${w.entity}.${w.field}${derived ? " (derived)" : ""}: ${w.states.join(" / ")}`, ok: hit ? (states === w.states.length && hit.states.length === w.states.length ? true : "partial") : false, detail: hit ? `found: ${hit.states.join(" / ")}` : derived ? "not found (a derived status: computed, not a workflow people move through)" : "not found" };
  }));

  const overrideRefs = rec.model.entities.flatMap((m) => m.fields.flatMap((f) => (f.overrides ?? []).map((r) => ({ sheet: m.source.sheet, ref: r, field: `${m.name}.${f.name}` }))));
  const overrides = scored(key.overrides.map((o: any) => {
    const b = box(o.location)!;
    const hit = overrideRefs.find((x) => overlaps(b, box(x.ref, x.sheet)!));
    return { what: `${o.location}: ${o.note}`, ok: Boolean(hit), detail: hit ? `found on ${hit.field}` : "not found" };
  }));

  // A data issue is surfaced when a finding or an open question cites evidence on that location.
  const ev = new Map(rec.evidence.map((e) => [e.id, e]));
  const cited = [...rec.findings.map((f) => ({ text: f.title, evidence: f.evidence })), ...rec.unknowns.map((u) => ({ text: u.question, evidence: u.evidence }))]
    .flatMap((x) => x.evidence.map((id) => ({ text: x.text, e: ev.get(id) })))
    .filter((x) => x.e?.sheet && x.e.range)
    .flatMap((x) => x.e!.range!.split(/[ ,]+/).map((r) => ({ text: x.text, b: box(r, x.e!.sheet!) })))
    .filter((x): x is { text: string; b: Box } => Boolean(x.b && x.b.c2 - x.b.c1 < 50 && x.b.r2 - x.b.r1 < 5000 && !(x.b.r2 - x.b.r1 > 0 && x.b.c2 - x.b.c1 > 0)));
  const dataIssues = scored(key.dataIssues.map((d: any) => {
    const b = box(d.location);
    const narrow = (h: { b: Box }) => b && overlaps(b, h.b) && (b.r2 - b.r1 > 0 || h.b.r1 === h.b.r2 || (h.b.r2 - h.b.r1) < 3);
    const hits = cited.filter(narrow);
    return { what: `[${d.kind}] ${d.location}: ${d.note}`, ok: hits.length ? true : false, detail: hits.length ? `cited by: ${[...new Set(hits.map((h) => h.text))].slice(0, 2).join(" | ")}` : "not surfaced" };
  }));

  const hidden = scored(key.hidden.map((h: any) => {
    if (h.kind === "sheet") { const s = inv.sheets.find((x) => x.name.toLowerCase() === String(h.location).replace(/!.*$/, "").toLowerCase()); return { what: `hidden sheet ${h.location}`, ok: s ? s.state !== "visible" : false, detail: s ? `state ${s.state}` : "sheet not read" }; }
    return { what: `hidden ${h.kind} ${h.location}`, ok: false, detail: "hidden rows and columns are not read by the inspection" };
  }));
  const names = new Set(inv.workbook.definedNames.map((d) => d.name.toLowerCase()));
  const namedRanges = scored(key.namedRanges.map((n: string) => ({ what: n, ok: names.has(n.toLowerCase()), detail: names.has(n.toLowerCase()) ? "read" : "not read" })));
  const tableNames = new Set(inv.sheets.flatMap((s) => s.tables.map((t) => t.name.toLowerCase())));
  const tables = scored(key.tables.map((n: string) => ({ what: n, ok: tableNames.has(n.toLowerCase()), detail: tableNames.has(n.toLowerCase()) ? "read" : "not read" })));
  const advanced = scored(key.advancedFeatures.filter((a: any) => /^[^!]+![A-Z]+\d+/.test(a.location ?? "")).map((a: any) => {
    const k = String(a.location).split(",")[0].split(":")[0].trim().toLowerCase(); // the first cell named; sheet names may hold spaces
    const st = cellStatus(k);
    return { what: `${a.feature} at ${a.location}`, ok: st === AGREES || st === AGREES_AS_OF, detail: st };
  }));

  return { entities, entityFalsePositives, relationships, calculations, parameters, workflows, overrides, dataIssues, hidden, namedRanges, tables, advanced, ambiguities: { expected: key.ambiguities.length, engineQuestions: rec.unknowns.length, note: "not matched automatically: free text" } };
}

// ---- Compatibility facts, read from the inventory --------------------------------------------------------------------
function compatibility(inv: Inventory, rec: Reconstruction) {
  const r = inv.recompute;
  const mism = r.mismatched.map((m) => {
    const cachedErr = typeof m.cached === "object" && m.cached !== null && "err" in (m.cached as any);
    const computedErr = typeof m.computed === "object" && m.computed !== null && "err" in (m.computed as any);
    return { ...m, kind: cachedErr && !computedErr ? "cached-error" : computedErr && !cachedErr ? "engine-error" : "different-value" };
  });
  const cross = inv.formulas.filter((f) => f.refs.some((x) => x.sheet.toLowerCase() !== f.sheet.toLowerCase())).length;
  const overrides = rec.model.entities.reduce((n, e) => n + e.fields.reduce((k, f) => k + (f.overrides?.length ?? 0), 0), 0);
  return {
    format: inv.source.format, bytes: inv.source.bytes,
    sheets: inv.sheets.length, hiddenSheets: inv.sheets.filter((s) => s.state !== "visible").map((s) => s.name),
    formulas: inv.formulas.length, checked: r.checked, matched: r.matched, volatileNotCompared: r.volatile.length,
    asOfSave: r.asOfSave ? { savedAt: new Date(r.asOfSave.savedAt).toISOString(), checked: r.asOfSave.checked, matched: r.asOfSave.matched, differ: r.asOfSave.differ.length } : null,
    mismatches: { cachedError: mism.filter((m) => m.kind === "cached-error").length, engineError: mism.filter((m) => m.kind === "engine-error").length, differentValue: mism.filter((m) => m.kind === "different-value").length },
    mismatchSamples: mism.slice(0, 12),
    notEvaluated: r.unsupported.length, unsupportedFunctions: [...new Set(r.unsupported.map((u) => u.fn))].sort(),
    parseErrors: inv.formulas.filter((f) => f.parseError).length,
    volatile: r.volatile.length, crossSheetFormulas: cross,
    namedRanges: inv.workbook.definedNames.length, tables: inv.sheets.reduce((n, s) => n + s.tables.length, 0),
    validations: inv.sheets.reduce((n, s) => n + s.validations.length, 0), conditionalFormats: inv.sheets.reduce((n, s) => n + s.conditionalFormats.length, 0),
    macros: inv.workbook.macros, externalLinks: inv.workbook.externalLinks, overridesFound: overrides, warnings: inv.workbook.warnings,
  };
}

// ---- The factory, run for real ------------------------------------------------------------------------------------------
async function factory(slug: string, inv: Inventory, rec: Reconstruction) {
  // A critical question has no default. To exercise the factory, the evaluation answers each one with its option that
  // does not hold the application, and says so: these are the evaluation's decisions, not a customer's.
  const first = buildSpec(rec);
  const answers: Record<string, { choice: string }> = {};
  for (const u of rec.unknowns) if (u.impact === "critical" && first.blocking.includes(u.question)) {
    const choice = u.options?.find((o) => !u.holds?.includes(o)); if (choice) answers[u.id] = { choice };
  }
  const { spec, digest, blocking } = Object.keys(answers).length ? buildSpec(rec, { answers }) : first;
  const out: any = { blocking: first.blocking, decidedByEvaluation: rec.unknowns.filter((u) => answers[u.id]).map((u) => ({ question: u.question, choice: answers[u.id].choice })), entities: spec.entities.length, steps: [] as string[] };
  if (blocking.length) { out.failedAt = "blocked"; out.failure = blocking.join("\n"); return out; }
  const plan = planMigration(inv, rec, spec);
  out.migrationPlan = { records: plan.records.length, flagged: plan.records.filter((r: any) => r.flags?.length).length, expectations: plan.expectations.length };
  if (NO_DEPLOY) return out;
  const dir = join(WORK, slug);
  rmSync(dir, { recursive: true, force: true });
  const gen = generate(spec, plan, { specVersion: 1, specDigest: digest, generator: GENERATOR });
  writeProject(gen, join(dir, "source"));
  const b = build(join(dir, "source"), gen.appName);
  out.steps.push(...b.evidence.map((e) => `${e.step}=${e.exitCode}`));
  if (!b.ok) { out.failedAt = b.evidence.at(-1)!.step; out.failure = b.evidence.at(-1)!.output.slice(-1500); return out; }
  const t = testArtifact(join(dir, "source"));
  out.tests = { passed: t.passed, failed: t.failed, names: t.tests.map((x) => `${x.ok ? "✔" : "✖"} ${x.name}`) };
  if (!t.ok) { out.failedAt = "tests"; out.failure = t.evidence.output.slice(-3000); return out; }
  const dep = await deploy(b.artifact!, join(dir, "state"), { owner: "owner" });
  try {
    out.migration = await migrate(dep, spec, plan);
    const rep = await verify(dep, spec, plan, t);
    out.verification = { ok: rep.ok, summary: rep.summary, critical: rep.critical.slice(0, 12), differences: rep.items.filter((i) => i.status === "difference").slice(0, 12).map((i) => ({ subject: i.subject, ref: i.ref, expected: i.expected, actual: i.actual, note: i.note })), groups: groups(rep.items) };
  } finally { stop(dep.pid); }
  return out;
}

/** Verification items grouped by category and the reason given, so every number in a summary can be traced. */
function groups(items: { kind: string; status: string; subject: string; note?: string }[]) {
  const by = new Map<string, { status: string; kind: string; reason: string; count: number; examples: string[] }>();
  for (const i of items) {
    const reason = (i.note ?? (i.status === "verified" ? "matches the workbook" : "no reason recorded")).replace(/migration converted [^,]+ from text/, "migration converted a value from text").replace(/saved value is .+? \(/, "saved value is an error (").replace(/gives .+?, and so does/, "gives a value, and so does");
    const k = `${i.status}|${i.kind}|${reason}`;
    const g = by.get(k) ?? { status: i.status, kind: i.kind, reason, count: 0, examples: [] };
    g.count++;
    if (g.examples.length < 3) g.examples.push(i.subject);
    by.set(k, g);
  }
  return [...by.values()].sort((a, b) => a.status.localeCompare(b.status) || b.count - a.count);
}

// ---- Reports ----------------------------------------------------------------------------------------------------------
const pct = (s: Scored) => (s.expected ? `${s.found}/${s.expected}` : "—");
const mark = (ok: boolean | "partial") => (ok === true ? "✔" : ok === "partial" ? "◐" : "✖");
function section(title: string, s: Scored) {
  if (!s.expected) return `### ${title}\n\nNone in the answer key.\n`;
  return `### ${title} — ${pct(s)} fully, ${s.items.filter((i) => i.ok === "partial").length} partly\n\n| | Expected | Engine |\n|---|---|---|\n${s.items.map((i) => `| ${mark(i.ok)} | ${i.what.replace(/\|/g, "\\|")} | ${i.detail.replace(/\|/g, "\\|")} |`).join("\n")}\n`;
}
function report(slug: string, key: Key, c: ReturnType<typeof compatibility>, s: ReturnType<typeof score>, f: any, rec: Reconstruction) {
  const v = f.verification;
  return `# ${slug}

**What it is (answer key):** ${key.purpose}

**What SI said it is:** ${rec.model.purpose}

## Compatibility

| | |
|---|---|
| Format, size | ${c.format}, ${(c.bytes / 1024).toFixed(0)} KB |
| Sheets | ${c.sheets}${c.hiddenSheets.length ? ` (hidden: ${c.hiddenSheets.join(", ")})` : ""} |
| Formulas | ${c.formulas}; ${c.crossSheetFormulas} refer to another sheet; ${c.volatile} volatile |
| Recalculation coverage | ${c.checked} of ${c.formulas} formula cells could be checked (${((100 * c.checked) / Math.max(1, c.formulas)).toFixed(1)}%); the rest: ${c.parseErrors} not parsed, ${c.notEvaluated} use unsupported functions, ${c.volatileNotCompared} depend on today's date |
| Recalculation agreement | ${c.matched} of ${c.checked} checked cells recompute to the cached value (${((100 * c.matched) / Math.max(1, c.checked)).toFixed(1)}%); ${c.matched} of all ${c.formulas} formulas (${((100 * c.matched) / Math.max(1, c.formulas)).toFixed(1)}%) are proven |
| Date-dependent cells | ${c.asOfSave ? `${c.asOfSave.matched} of ${c.asOfSave.checked} agree when computed as of the file's last save (${c.asOfSave.savedAt.slice(0, 10)}); kept apart from the strict check` : "no save date in the file; not compared"} |
| Differences | ${c.mismatches.differentValue} different values, ${c.mismatches.engineError} where SI gets an error, ${c.mismatches.cachedError} where the *saved* value is an error and SI computes one |
| Not evaluated | ${c.notEvaluated} cells${c.unsupportedFunctions.length ? ` (unsupported: ${c.unsupportedFunctions.join(", ")})` : ""} |
| Named ranges, tables | ${c.namedRanges} names, ${c.tables} tables |
| Validations, conditional formats | ${c.validations}, ${c.conditionalFormats} |
| Hand-typed values in formula columns | ${c.overridesFound} |
| Macros, external links | ${c.macros ? "yes (not run)" : "none"}, ${c.externalLinks} |

${c.mismatchSamples.length ? `Differences (first ${c.mismatchSamples.length}):\n\n| Cell | Saved value | SI computes | Kind |\n|---|---|---|---|\n${c.mismatchSamples.map((m: any) => `| ${m.sheet}!${m.ref} | ${JSON.stringify(m.cached)} | ${JSON.stringify(m.computed)} | ${m.kind} |`).join("\n")}\n` : ""}
## Reconstruction against the answer key

Rules: an entity matches when SI found a record type on the same sheet with its header within one row. A relationship
matches when that entity's field with the same header refers to the expected entity, fully when the referenced field
matches too. A calculation scores fully when its cell recomputes to the cached value *and* SI modelled it (as a rule on a
record type or a report output). A data issue is surfaced when a finding or open question cites evidence on that cell
or a narrow range overlapping it.

${section("Entities", s.entities)}
${s.entityFalsePositives.length ? `Record types SI found that the key does not have (false positives or summaries): ${s.entityFalsePositives.join("; ")}.\n` : "No extra record types.\n"}
${section("Relationships", s.relationships)}
${section("Calculations", s.calculations)}
${section("Parameters", s.parameters)}
${section("Workflows", s.workflows)}
${section("Hand-typed overrides", s.overrides)}
${section("Data issues", s.dataIssues)}
${section("Hidden content", s.hidden)}
${section("Named ranges", s.namedRanges)}
${section("Tables", s.tables)}
${section("Advanced formulas", s.advanced)}
### Ambiguities

The key lists ${s.ambiguities.expected} questions a person would need to answer; SI raised ${s.ambiguities.engineQuestions} open questions. These are free text and are not matched automatically.
${f.blocking?.length ? `
SI refused to build until ${f.blocking.length} critical question${f.blocking.length > 1 ? "s were" : " was"} answered. **The evaluation answered ${f.decidedByEvaluation.length === 1 ? "it" : "them"} itself, choosing to build without the results in question; no customer made this decision:**

${f.decidedByEvaluation.map((d: any) => `- ${d.question} → *${d.choice}*`).join("\n")}
` : ""}
## Generated application

${f.failedAt ? `**Stopped at ${f.failedAt}.**\n\n\`\`\`\n${String(f.failure).slice(-1500)}\n\`\`\`\n` : !v ? "Not run (--no-deploy).\n" : `- Steps: ${f.steps.join(", ")}; behaviour tests ${f.tests.passed} passed, ${f.tests.failed} failed.
- Migration: ${f.migration.map((m: any) => `${m.entity} ${m.added}`).join(", ")} records (${f.migrationPlan.flagged} flagged for a person to check).
- Verification: **${v.ok ? "passed" : "did not pass"}** — ${Object.entries(v.summary).map(([k, n]) => `${k} ${n}`).join(", ")}.
${v.critical.length ? `- Blocking: ${v.critical.slice(0, 6).join("; ")}\n` : ""}
Where each category comes from (in this evaluation SI's default decisions were accepted on the customer's behalf, so
"approved-change" means *a change the default decisions make*, not one a customer approved):

| Category | Kind | Reason | Count | Examples |
|---|---|---|---|---|
${v.groups.map((g: any) => `| ${CATEGORY[g.status] ?? g.status} | ${g.kind} | ${g.reason.replace(/\|/g, "\\|")} | ${g.count} | ${g.examples.join("; ").replace(/\|/g, "\\|")} |`).join("\n")}
${v.differences.length ? `\nDifferences requiring customer review (first ${v.differences.length}):\n\n| Subject | Expected | App |\n|---|---|---|\n${v.differences.map((d: any) => `| ${d.subject}${d.ref ? ` (${d.ref})` : ""} | ${JSON.stringify(d.expected)} | ${JSON.stringify(d.actual)} |`).join("\n")}\n` : ""}`}
`;
}

const CATEGORY: Record<string, string> = { verified: "Verified", partial: "Partially verified", unverified: "Unverified", difference: "Difference requiring customer review", "approved-change": "Change under the default decisions" };

function matrix(results: any[], baseline: any[] | null) {
  const b = (slug: string) => baseline?.find((x) => x.slug === slug);
  const p = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(0)}%` : "—");
  const sc = (x: any) => (x?.expected ? `${x.found}/${x.expected}` : "—");
  const row = (r: any) => {
    const c = r.compatibility, s = r.score, f = r.factory, v = f.verification;
    const base = b(r.slug);
    return { r, c, s, f, v, base };
  };
  const rows = results.map(row);
  return `# Compatibility matrix

Generated by \`scripts/evaluate-corpus.ts\` on ${new Date().toISOString().slice(0, 10)} (generator ${GENERATOR}). The corpus is synthetic
(\`corpus/README.md\`): it stands in for real customer workbooks and is evidence about these five files only.
Recalculation agreement is against the values cached by LibreOffice 24.2, which wrote the files, not Excel.

## Workbook features

| Workbook | Format, size | Sheets (hidden) | Formulas | Cross-sheet | Volatile | Names | Tables | Validations | Typed over formulas | Macros, external links | Unsupported functions |
|---|---|---|---|---|---|---|---|---|---|---|---|
${rows.map(({ r, c }) => `| ${r.slug} | ${c.format}, ${(c.bytes / 1024).toFixed(0)} KB | ${c.sheets} (${c.hiddenSheets.length}) | ${c.formulas} | ${c.crossSheetFormulas} | ${c.volatile} | ${c.namedRanges} | ${c.tables} | ${c.validations} | ${c.overridesFound} | ${c.macros ? "macros present (not run)" : "none"}, ${c.externalLinks} | ${c.unsupportedFunctions.join(", ") || "none"} |`).join("\n")}

## Formula recalculation

| Workbook | Checked (coverage) | Agree with saved value | Proven of all formulas | Date-dependent, as of last save | Not parsed | Unsupported | Saved value is an error | Baseline proven |
|---|---|---|---|---|---|---|---|---|
${rows.map(({ r, c, base }) => `| ${r.slug} | ${c.checked}/${c.formulas} (${p(c.checked, c.formulas)}) | ${c.matched}/${c.checked} (${p(c.matched, c.checked)}) | ${p(c.matched, c.formulas)} | ${c.asOfSave ? `${c.asOfSave.matched}/${c.asOfSave.checked}` : "—"} | ${c.parseErrors} | ${c.notEvaluated} | ${c.mismatches.cachedError} | ${base ? `${base.compatibility.matched}/${base.compatibility.formulas} (${base.compatibility.parseErrors} not parsed)` : "—"} |`).join("\n")}

## Reconstruction against the answer key (now / baseline)

| Workbook | Entities | Extra record types | Relationships | Calculations modelled and proven | Parameters | Workflows | Overrides | Data issues surfaced | Hidden content | Questions raised (key lists) |
|---|---|---|---|---|---|---|---|---|---|---|
${rows.map(({ r, s, base }) => { const bs = base?.score ?? {}; const both = (k: string) => `${sc(s[k])}${bs[k] ? ` / ${sc(bs[k])}` : ""}`; return `| ${r.slug} | ${both("entities")} | ${(s.entityFalsePositives ?? []).length} | ${both("relationships")} | ${both("calculations")} | ${both("parameters")} | ${both("workflows")} | ${both("overrides")} | ${both("dataIssues")} | ${both("hidden")} | ${s.ambiguities?.engineQuestions ?? "—"} (${s.ambiguities?.expected ?? "—"}) |`; }).join("\n")}

## Generated application (built, tested, deployed on a local AppBoundry host, migrated, verified)

| Workbook | Result | Records migrated (flagged) | Behaviour tests | Verified | Partially verified | Unverified | Difference requiring customer review | Change under the default decisions |
|---|---|---|---|---|---|---|---|---|
${rows.map(({ r, f, v }) => `| ${r.slug} | ${f.failedAt ? `stopped at ${f.failedAt}` : v ? (v.ok ? "verification passed" : "verification did not pass") : "not run"} | ${f.migrationPlan?.records ?? "—"} (${f.migrationPlan?.flagged ?? "—"}) | ${f.tests ? `${f.tests.passed}/${f.tests.passed + f.tests.failed}` : "—"} | ${v?.summary.verified ?? "—"} | ${v?.summary.partial ?? "—"} | ${v?.summary.unverified ?? "—"} | ${v?.summary.difference ?? "—"} | ${v?.summary["approved-change"] ?? "—"} |`).join("\n")}

Baseline: the first run of this harness, before any change made for the corpus (\`results-baseline.json\`); at that
point no workbook got past the generated application's build or tests.
`;
}

// ---- Run --------------------------------------------------------------------------------------------------------------------
mkdirSync(OUT, { recursive: true });
const results: any[] = [];
for (const slug of SLUGS.length ? SLUGS : ALL) {
  const key = JSON.parse(readFileSync(join(ROOT, "corpus", `${slug}.expected.json`), "utf8"));
  const bytes = new Uint8Array(readFileSync(join(ROOT, "corpus", `${slug}.xlsx`)));
  const t0 = Date.now();
  const inv = inspect(bytes, `${slug}.xlsx`);
  const rec = reconstruct(inv);
  const analysisMs = Date.now() - t0;
  const c = compatibility(inv, rec);
  const s = score(key, inv, rec);
  console.log(`${slug}: proven ${c.matched}/${c.formulas} (checked ${c.checked}, parse errors ${c.parseErrors}), entities ${pct(s.entities)}, relationships ${pct(s.relationships)}, calculations ${pct(s.calculations)}, data issues ${pct(s.dataIssues)} …`);
  const f = await factory(slug, inv, rec);
  console.log(`  factory: ${f.failedAt ? `stopped at ${f.failedAt}` : f.verification ? `verification ${f.verification.ok ? "passed" : "did not pass"} ${JSON.stringify(f.verification.summary)}` : "skipped"}`);
  writeFileSync(join(OUT, `${slug}.md`), report(slug, key, c, s, f, rec));
  results.push({ slug, analysisMs, compatibility: c, score: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v && typeof v === "object" && "items" in v ? { expected: (v as Scored).expected, found: (v as Scored).found, partial: (v as Scored).items.filter((i) => i.ok === "partial").length } : v])), factory: { ...f, failure: f.failure ? String(f.failure).slice(-600) : undefined }, stats: rec.stats });
}
writeFileSync(join(OUT, "results.json"), JSON.stringify({ generator: GENERATOR, at: new Date().toISOString(), results }, null, 2) + "\n");
if (!SLUGS.length) {
  const basePath = join(OUT, "results-baseline.json");
  const baseline = existsSync(basePath) ? JSON.parse(readFileSync(basePath, "utf8")).results : null;
  writeFileSync(join(OUT, "compatibility-matrix.md"), matrix(results, baseline));
}
console.log("wrote", OUT);
