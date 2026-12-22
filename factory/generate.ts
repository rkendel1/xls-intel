/**
 * Spec → a complete FeltKit application (source files). Deterministic: the same spec and migration plan always produce
 * the same files. Nothing is added that the spec does not say; the calculation runtime is Spreadsheet Intelligence's
 * own verified engine (engine/calc.ts, engine/runtime.ts), copied unchanged except for their import line.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MigrationPlan } from "../engine/migrate.ts";
import { RESERVED_COLLECTIONS } from "@feltdb/feltkit";
import { canonicalJson, sha256 } from "../engine/sha256.ts";
import { compose, contract, summarize } from "../engine/capabilities.ts";
import { traceSteps, type ProcessSpec, type SpecEntity, type SpecField } from "../engine/spec.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE = join(HERE, "..", "engine");

export interface GeneratedFile { path: string; content: string; sha256: string }
export interface Generated { appName: string; files: GeneratedFile[]; digest: string; runtime: { calc: string; runtime: string } }

/** Versions of what a generated application depends on: the same ones Spreadsheet Intelligence runs and verified with. */
export function dependencyVersions(root = join(HERE, "..")): Record<string, string> {
  const v = (p: string) => JSON.parse(readFileSync(join(root, "node_modules", p, "package.json"), "utf8")).version as string;
  return { "@feltdb/feltkit": v("@feltdb/feltkit"), "@feltdb/core": v("@feltdb/core"), react: v("react"), "react-dom": v("react-dom"), vite: v("vite"), "@vitejs/plugin-react": v("@vitejs/plugin-react"), typescript: v("typescript"), "@types/react": v("@types/react"), "@types/react-dom": v("@types/react-dom"), "@types/node": v("@types/node") };
}

const J = (v: unknown) => JSON.stringify(v, null, 2);
/** The specification's role words → the generated application's FeltKit permissions. */
export const PERMISSION: Record<string, string> = { read: "data.read", write: "data.write", settings: "settings.write", override: "override.write", setAnyStatus: "status.any", import: "import.run", approve: "workflow.approve" };
/** Development and verification accounts: invented, generic, one per role. */
export const DEV_USER: Record<string, { id: string; name: string }> = { owner: { id: "olive", name: "Olive Owner" }, approver: { id: "april", name: "April Approver" }, editor: { id: "eddie", name: "Eddie Editor" }, viewer: { id: "vera", name: "Vera Viewer" } };
const NUMERIC = new Set(["number", "integer", "currency", "percent"]);

function schemaFor(f: SpecField): string {
  if (NUMERIC.has(f.type)) return "s.optional(s.number())";
  if (f.type === "boolean") return "s.optional(s.boolean())";
  return "s.optional(s.string({ maxLength: 2000 }))";
}

/** The runtime's view of the spec: only what computation needs. */
export function runtimeSpec(spec: ProcessSpec) {
  return {
    entities: spec.entities.map((e) => ({ name: e.name, collection: e.collection, label: e.label, idField: e.idField, uniqueId: e.uniqueId, ...(e.hidden ? { hidden: true } : {}), ...(e.partOf ? { partOf: e.partOf } : {}), fields: e.fields.map((f) => ({ name: f.name, label: f.label, type: f.type, required: f.required, ...(f.enum ? { enum: f.enum, enforceEnum: Boolean(f.enforceEnum) } : {}), ...(f.reference ? { reference: f.reference } : {}), ...(f.calc ? { calc: { expr: f.calc.expr, explain: f.calc.explain, formula: f.calc.formula, volatile: f.calc.volatile, ...(f.calc.trace ? { steps: traceSteps(f.calc.trace) } : {}) } } : {}), ...(f.source?.hidden ? { hidden: true } : {}), ...(f.overridable ? { overridable: true } : {}), ...(f.identifier ? { identifier: true } : {}) })) })),
    parameters: spec.parameters.map((p) => ({ name: p.name, label: p.label, value: p.value, ...(p.hidden ? { hidden: true } : {}) })),
    workflows: spec.workflows,
    reports: spec.reports.map((r) => ({ ...r, outputs: r.outputs.map(({ trace, ...o }) => ({ ...o, ...(trace ? { steps: traceSteps(trace) } : {}) })) })),
    roles: spec.roles,
  };
}

/** Collection and module names the generated application itself uses, beside FeltKit's reserved ones. */
const GENERATOR_NAMES = new Set(["app", "settings", "history", "reports", "activity", "meta", "auth", "tenants", "api"]);
/**
 * The specification with collection names the platform accepts: an entity whose name FeltKit reserves (its exported
 * RESERVED_COLLECTIONS, e.g. "jobs") or this generator uses gets a "Records" suffix. Its name, label and data are
 * unchanged. Generation, migration and verification all go through this, so they agree.
 */
export function forPlatform(spec: ProcessSpec): ProcessSpec {
  const taken = new Set<string>();
  const entities = spec.entities.map((e) => {
    let c = e.collection;
    const blocked = (x: string) => RESERVED_COLLECTIONS.has(x) || GENERATOR_NAMES.has(x) || x.startsWith("_") || taken.has(x);
    if (blocked(c)) { c = `${e.collection}Records`; for (let i = 2; blocked(c); i++) c = `${e.collection}Records${i}`; }
    taken.add(c);
    return c === e.collection ? e : { ...e, collection: c };
  });
  return entities.every((e, i) => e === spec.entities[i]) ? spec : { ...spec, entities };
}

/** The application's id. FeltKit's start with a letter; a workbook called "2026 Jobs" does not. */
export const appId = (name: string) => (/^[a-z]/.test(name) ? name : `app-${name}`);

export function generate(approved: ProcessSpec, plan: MigrationPlan, opts: { specVersion: number; specDigest: string; generator: string }): Generated {
  // The stored composition describes the specification; one that no longer matches its content is refused.
  const uses = compose(approved);
  if (approved.composition && canonicalJson(approved.composition) !== canonicalJson(uses)) throw new Error("The specification's capability composition does not match its content; rebuild the specification.");
  const spec = forPlatform(approved);
  const files: { path: string; content: string }[] = [];
  const add = (path: string, content: string) => files.push({ path, content });
  const name = appId(spec.app.name);
  const deps = dependencyVersions();
  const calcSrc = readFileSync(join(ENGINE, "calc.ts"), "utf8");
  const runtimeSrc = readFileSync(join(ENGINE, "runtime.ts"), "utf8");
  const rulesSrc = readFileSync(join(ENGINE, "rules.ts"), "utf8");
  const rt = runtimeSpec(spec);

  add("package.json", J({
    name, private: true, version: "1.0.0", type: "module",
    scripts: { dev: "feltkit dev", build: "feltkit build --target appboundry", test: "feltkit test", typecheck: "tsc --noEmit", start: "appboundry run " + name + ".app" },
    dependencies: { "@feltdb/feltkit": deps["@feltdb/feltkit"], "@feltdb/core": deps["@feltdb/core"], react: deps.react, "react-dom": deps["react-dom"] },
    devDependencies: { "@types/node": deps["@types/node"], "@types/react": deps["@types/react"], "@types/react-dom": deps["@types/react-dom"], "@vitejs/plugin-react": deps["@vitejs/plugin-react"], typescript: deps.typescript, vite: deps.vite },
  }) + "\n");
  add("tsconfig.json", J({ compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler", lib: ["ES2023", "DOM", "DOM.Iterable"], jsx: "react-jsx", strict: true, noEmit: true, skipLibCheck: true, allowImportingTsExtensions: true, types: ["node", "vite/client"], resolveJsonModule: true }, include: ["src", "feltkit", "tests"] }) + "\n");
  add("vite.config.ts", `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({ plugins: [react()] });\n`);
  add(".gitignore", "node_modules/\ndist/\n.feltkit/\n*.app/\n*.app\n");
  add("index.html", `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${escapeHtml(spec.app.title)}</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.tsx"></script>\n  </body>\n</html>\n`);

  // ---- Backend ---------------------------------------------------------------------------------------------------
  add("feltkit/_calc.ts", calcSrc);
  add("feltkit/_runtime.ts", runtimeSrc.replace('from "./calc.ts"', 'from "./_calc.js"'));
  add("feltkit/_rules.ts", rulesSrc);
  add("feltkit/_spec.ts", `/** The approved process specification this application implements (version ${opts.specVersion}, sha256 ${opts.specDigest}). Generated; change the spec, not this file. */\nexport const SPEC = ${J(rt)} as const;\n\nexport const SPEC_VERSION = ${opts.specVersion};\nexport const SPEC_DIGEST = ${JSON.stringify(opts.specDigest)};\n`);
  const collections = spec.entities.map((e) => {
    const fields = e.fields.filter((f) => !f.calc).map((f) => `    ${f.name}: ${schemaFor(f)},`);
    const overrides = e.fields.filter((f) => f.overridable).flatMap((f) => [`    ${f.name}Override: s.optional(s.number()),`, `    ${f.name}OverrideReason: s.optional(s.string({ maxLength: 500 })),`]);
    const opt = [e.uniqueId && e.idField ? `unique: [[${JSON.stringify(e.idField)}]]` : "", `indexes: [{ fields: ["sourceRow"] }${e.fields.filter((f) => f.reference || f.enum).map((f) => `, { fields: [${JSON.stringify(f.name)}] }`).join("")}]`].filter(Boolean).join(", ");
    return `/** ${e.label}: ${e.source.sheet ? `from ${e.source.sheet}!${e.source.range}` : "added by an approved change request; no sheet holds it"}. */\nexport const ${e.collection} = app.collection(\n  ${JSON.stringify(e.collection)},\n  {\n${[...fields, ...overrides].join("\n")}\n    sourceRow: s.optional(s.string()),\n    flags: s.optional(s.array(s.string({ maxLength: 500 }), { maxItems: 50 })),\n    revision: s.integer(),\n    updatedAt: s.number(),\n  },\n  { ${opt} },\n);`;
  });
  add("feltkit/app.ts", `/**
 * ${spec.app.title}
 * ${spec.app.purpose}
 *
 * Generated by Spreadsheet Intelligence from process specification version ${opts.specVersion} (sha256 ${opts.specDigest.slice(0, 16)}…),
 * reconstructed from ${spec.source.workbook} (sha256 ${spec.source.sha256.slice(0, 16)}…). It runs on its own: nothing here calls
 * Spreadsheet Intelligence.
 */
import { feltkit, s } from "@feltdb/feltkit";

export const app = feltkit({
  name: ${JSON.stringify(name)},
  description: ${JSON.stringify(spec.app.purpose.slice(0, 300))},
  roles: {
${spec.roles.map((r) => `    ${r.name}: ${JSON.stringify([...r.may.map((x) => PERMISSION[x]).filter(Boolean), ...(r.name === "owner" ? ["data.remove"] : [])])},`).join("\n")}
  },
  dev: {
    users: [
${spec.roles.map((r) => `      { id: ${JSON.stringify(DEV_USER[r.name]?.id ?? r.name)}, name: ${JSON.stringify(DEV_USER[r.name]?.name ?? r.label)}, roles: [${JSON.stringify(r.name)}] },`).join("\n")}
    ],
  },
});

${collections.join("\n\n")}

/** Settings: the workbook's named and labelled values. A stored value replaces the specification's starting value. */
export const settings = app.collection(
  "settings",
  { name: s.string({ maxLength: 80 }), num: s.optional(s.number()), text: s.optional(s.string({ maxLength: 500 })), updatedAt: s.number(), updatedBy: s.string() },
  { unique: [["name"]] },
);

/** Every change, in order, with who made it: recorded in the same transaction as the change. */
export const history = app.auditTrail("history", { subjects: ${JSON.stringify(spec.entities.map((e) => e.name).concat(["settings"]))} as const });
`);

  add("feltkit/_logic.ts", `/** Shared rules: loading records, computing calculated fields, validating writes. Not functions themselves. */
import { fail } from "@feltdb/feltkit";
import { app, history, settings, ${spec.entities.map((e) => e.collection).join(", ")} } from "./app.js";
import { Computer, type Rec } from "./_runtime.js";
import { fieldProblem, lockedReason } from "./_rules.js";
import { SPEC } from "./_spec.js";

void app;
export const COLLECTIONS: Record<string, any> = { ${spec.entities.map((e) => `${JSON.stringify(e.name)}: ${e.collection}`).join(", ")} };
export const LIMIT = 5000;

export function entitySpec(name: string): any {
  const e = (SPEC.entities as unknown as any[]).find((x) => x.name === name);
  if (!e) fail("NOT_FOUND", \`No entity \${name}\`);
  return e;
}

export async function params(ctx: any): Promise<Record<string, any>> {
  const stored = await ctx.db.find(settings, {}, { limit: 500 });
  const out: Record<string, any> = {};
  for (const p of SPEC.parameters as unknown as any[]) {
    const s = stored.find((x: any) => x.name === p.name);
    out[p.name] = s ? (s.num ?? s.text ?? null) : p.value;
  }
  return out;
}

/** All records and a computer over them: lookups and totals span tables, as the workbook's formulas did. */
export async function computer(ctx: any): Promise<{ c: Computer; data: Record<string, Rec[]> }> {
  const data: Record<string, Rec[]> = {};
  for (const e of SPEC.entities as unknown as any[]) data[e.name] = await ctx.db.find(COLLECTIONS[e.name], {}, { limit: LIMIT });
  return { c: new Computer(SPEC as any, data, await params(ctx), Date.now()), data };
}

const today = () => new Date(Date.now()).toISOString().slice(0, 10);
export { today };

/** The specification's role words for the person making this call ("write", "approve", "setAnyStatus"). */
const PERMISSION: Record<string, string> = ${JSON.stringify(PERMISSION)};
export const canOf = (ctx: any) => (word: string) => Boolean(PERMISSION[word] && ctx.auth.has(PERMISSION[word]));

export const workflowOf = (entity: string): any => (SPEC.workflows as unknown as any[]).find((w) => w.entity === entity);

/** Refuses a change to a record whose status is locked, or to a line of a document that is (lock-after-step). */
export async function assertEditable(ctx: any, entity: string, rec: Rec | null, values: Record<string, any> = {}) {
  const e = entitySpec(entity);
  const own = lockedReason(workflowOf(entity), rec);
  if (own) fail("FAILED_PRECONDITION", own);
  if (e.partOf) {
    const docId = (values as any)[e.partOf.field] ?? (rec as any)?.[e.partOf.field];
    const doc = entitySpec(e.partOf.entity);
    if (docId !== undefined && doc.idField) {
      const [parent] = await ctx.db.find(COLLECTIONS[doc.name], { [doc.idField]: docId }, { limit: 1 });
      const why = lockedReason(workflowOf(doc.name), parent);
      if (why) fail("FAILED_PRECONDITION", \`The \${doc.label.replace(/s$/, "").toLowerCase()} \${docId}: \${why}\`);
    }
  }
}

/** How many lines of each kind belong to a document (complete-before-step). */
export async function lineCounts(ctx: any, entity: string, rec: Rec): Promise<{ counts: Record<string, number>; labels: Record<string, string> }> {
  const e = entitySpec(entity);
  const counts: Record<string, number> = {}, labels: Record<string, string> = {};
  for (const l of SPEC.entities as unknown as any[]) {
    if (l.partOf?.entity !== entity || !e.idField) continue;
    counts[l.name] = (await ctx.db.find(COLLECTIONS[l.name], { [l.partOf.field]: (rec as any)[e.idField] }, { limit: LIMIT })).length;
    labels[l.name] = l.label.replace(/s$/, "").toLowerCase();
  }
  return { counts, labels };
}

/** Checks a create or update against the specification's rules. \`existing\` is the record being updated. */
export async function validate(ctx: any, entity: string, values: Record<string, any>, existing: Rec | null) {
  const e = entitySpec(entity);
  const merged: Record<string, any> = { ...(existing ?? {}), ...values };
  const problem = fieldProblem(e, merged, values);
  if (problem) fail("INVALID_ARGUMENT", problem);
  for (const f of e.fields as unknown as any[]) {
    if (f.calc || !(f.name in values)) continue;
    const v = merged[f.name];
    if (v === undefined || v === null || v === "") continue;
    if (f.reference?.enforce) {
      const target = entitySpec(f.reference.entity);
      const found = await ctx.db.find(COLLECTIONS[target.name], { [f.reference.field]: v }, { limit: 1 });
      if (!found.length) fail("FAILED_PRECONDITION", \`\${f.label} \${v} is not a known \${target.label.toLowerCase()}\`);
    }
  }
  if (e.idField && e.uniqueId && e.idField in values) {
    const dup = await ctx.db.find(COLLECTIONS[entity], { [e.idField]: values[e.idField] }, { limit: 2 });
    if (dup.some((d: any) => d.id !== existing?.id)) fail("CONFLICT", \`\${values[e.idField]} already exists\`);
  }
}

export async function record(ctx: any, entity: string, id: string, type: string, data: Record<string, unknown>) {
  await history.record(ctx, { subject: entity as never, id, type, data });
}
`);

  for (const e of spec.entities) add(`feltkit/${e.collection}.ts`, entityModule(spec, e));
  add("feltkit/reports.ts", `/** Reports: computed from current records with the workbook's own formulas. */
import { fail, s } from "@feltdb/feltkit";
import { app } from "./app.js";
import { computer } from "./_logic.js";
import { SPEC } from "./_spec.js";

export const list = app.query({ access: "data.read", handler: () => (SPEC.reports as unknown as any[]).map((r) => ({ name: r.name, label: r.label })) });

export const run = app.query({
  access: "data.read",
  args: { name: s.string() },
  handler: async (ctx, { name }) => {
    const r = (SPEC.reports as unknown as any[]).find((x) => x.name === name);
    if (!r) fail("NOT_FOUND", \`No report \${name}\`);
    const { c } = await computer(ctx);
    return {
      name: r.name,
      label: r.label,
      rows: r.rows.map((row: any) => ({ label: row.label, metrics: Object.fromEntries(row.metrics.map((m: any) => [m.name, c.evaluate(m.expr)])) })),
      columns: (r.rows[0]?.metrics ?? []).map((m: any) => ({ name: m.name, label: m.label })),
      outputs: r.outputs.map((o: any) => ({ label: o.label, value: c.evaluate(o.expr), type: o.type, explain: o.explain, steps: o.steps })),
    };
  },
});
`);
  add("feltkit/settings.ts", `/** Settings: the values the rules read (tax rate, thresholds). Owners change them; every change is recorded. */
import { fail, s } from "@feltdb/feltkit";
import { app, settings } from "./app.js";
import { params, record } from "./_logic.js";
import { SPEC } from "./_spec.js";

export const list = app.query({
  access: "data.read",
  handler: async (ctx) => { const p = await params(ctx); return (SPEC.parameters as unknown as any[]).map((x) => ({ name: x.name, label: x.label, value: p[x.name], initial: x.value, ...(x.hidden ? { hidden: true } : {}) })); },
});

export const set = app.mutation({
  access: "settings.write",
  args: { name: s.string(), value: s.union([s.number(), s.string({ maxLength: 500 })]) },
  handler: async (ctx, { name, value }) => {
    const p = (SPEC.parameters as unknown as any[]).find((x) => x.name === name);
    if (!p) fail("NOT_FOUND", \`No setting \${name}\`);
    if (typeof p.value === "number" && typeof value !== "number") fail("INVALID_ARGUMENT", \`\${p.label} is a number\`);
    const by = ctx.auth.requirePrincipal().id;
    const [cur] = await ctx.db.find(settings, { name }, { limit: 1 });
    const fields = { name, ...(typeof value === "number" ? { num: value } : { text: value }), updatedAt: Date.now(), updatedBy: by };
    if (cur) await ctx.db.replace(settings, cur.id, fields); else await ctx.db.insert(settings, fields);
    await record(ctx, "settings", name, "settings.changed", { name, value });
  },
});
`);
  add("feltkit/activity.ts", `/** The history of one record. */
import { s } from "@feltdb/feltkit";
import { app, history } from "./app.js";

export const of = app.query({
  access: "data.read",
  args: { entity: s.string(), id: s.string() },
  handler: (ctx, { entity, id }) => history.history(ctx, entity as never, id),
});
`);
  add("feltkit/meta.ts", `/** What this application is and where it came from: shown on its About screen. */
import { app } from "./app.js";
import { SPEC, SPEC_DIGEST, SPEC_VERSION } from "./_spec.js";

export const about = app.query({
  access: "public",
  handler: () => ({ title: ${JSON.stringify(spec.app.title)}, purpose: ${JSON.stringify(spec.app.purpose)}, specVersion: SPEC_VERSION, specDigest: SPEC_DIGEST, source: ${J(spec.source)}, entities: (SPEC.entities as unknown as any[]).map((e) => ({ name: e.name, label: e.label, fields: e.fields })), workflows: SPEC.workflows, roles: SPEC.roles }),
});
`);

  // ---- Frontend ---------------------------------------------------------------------------------------------------
  // The screens are real source files (factory/templates), the same for every application: they read the specification.
  add("src/main.tsx", readFileSync(join(HERE, "templates", "main.tsx"), "utf8"));
  add("src/styles.css", readFileSync(join(HERE, "templates", "styles.css"), "utf8"));

  // ---- Tests the customer keeps ------------------------------------------------------------------------------------
  add("tests/migration.json", J({ records: plan.records, expectations: plan.expectations, reportExpectations: plan.reportExpectations }) + "\n");
  add("tests/behavior.test.ts", testFile(spec, name));
  add("README.md", readme(spec, name, opts));
  add("capabilities.json", J({ format: "si.capabilities/1", catalog: "engine/capabilities.ts", uses: uses.map((u) => ({ ...u, name: contract(u.capability)?.name ?? u.capability })), summary: summarize(uses), shared: { "feltkit/_calc.ts": sha256(calcSrc), "feltkit/_runtime.ts": sha256(runtimeSrc), "feltkit/_rules.ts": sha256(rulesSrc), "src/main.tsx": sha256(readFileSync(join(HERE, "templates", "main.tsx"), "utf8")) } }) + "\n");

  const out = files.sort((a, b) => a.path.localeCompare(b.path)).map((f) => ({ ...f, sha256: sha256(f.content) }));
  return { appName: name, files: out, digest: sha256(out.map((f) => `${f.path}:${f.sha256}`).join("\n")), runtime: { calc: sha256(calcSrc), runtime: sha256(runtimeSrc) } };
}

function entityModule(spec: ProcessSpec, e: SpecEntity): string {
  const wf = spec.workflows.find((w) => w.entity === e.name);
  const inputs = e.fields.filter((f) => !f.calc);
  const valuesSchema = `s.object({\n${inputs.map((f) => `    ${f.name}: ${schemaFor(f)},`).join("\n")}\n  })`;
  const importSchema = `s.object({\n${[...inputs.map((f) => `      ${f.name}: ${schemaFor(f)},`), ...e.fields.filter((f) => f.overridable).flatMap((f) => [`      ${f.name}Override: s.optional(s.number()),`, `      ${f.name}OverrideReason: s.optional(s.string({ maxLength: 500 })),`])].join("\n")}\n    })`;
  const overridable = e.fields.filter((f) => f.overridable);
  return `/** ${e.label}: list, read, create, update, remove${wf ? ", move through its statuses" : ""}${overridable.length ? ", record overrides" : ""}, import. */
import { fail, s } from "@feltdb/feltkit";
import { app, ${e.collection} } from "./app.js";
import { assertEditable, canOf, computer, entitySpec, lineCounts, record, today, validate, workflowOf } from "./_logic.js";
${wf ? 'import { checkTransition } from "./_rules.js";\n' : ""}void assertEditable; void canOf; void entitySpec; void lineCounts; void workflowOf;
const ENTITY = ${JSON.stringify(e.name)};
const values = ${valuesSchema};

export const list = app.query({
  access: "data.read",
  handler: async (ctx) => {
    const { c, data } = await computer(ctx);
    return data[ENTITY].map((r) => c.row(ENTITY, r));
  },
});

export const get = app.query({
  access: "data.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const { c, data } = await computer(ctx);
    const r = data[ENTITY].find((x) => x.id === id);
    if (!r) fail("NOT_FOUND", "No such record");
    return c.row(ENTITY, r);
  },
});

export const create = app.mutation({
  access: "data.write",
  args: { values },
  handler: async (ctx, { values: v }) => {
    ${wf ? `if (v.${wf.field} !== undefined && v.${wf.field} !== null && !ctx.auth.has("status.any") && v.${wf.field} !== ${JSON.stringify(wf.states[0])}) fail("FAILED_PRECONDITION", "New records start at ${wf.states[0]}");\n    ` : ""}const clean = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== null && (x as unknown) !== ""));
    ${wf ? `if (clean.${wf.field} === undefined) clean.${wf.field} = ${JSON.stringify(wf.states[0])};\n    ` : ""}await assertEditable(ctx, ENTITY, null, clean);
    await validate(ctx, ENTITY, clean, null);
    const id = await ctx.db.insert(${e.collection}, { ...clean, revision: 1, updatedAt: Date.now() });
    await record(ctx, ENTITY, id, "created", clean);
    return id;
  },
});

export const update = app.mutation({
  access: "data.write",
  args: { id: s.string(), revision: s.integer(), values },
  handler: async (ctx, { id, revision, values: v }) => {
    const cur = await ctx.db.get(${e.collection}, id);
    if (!cur) fail("NOT_FOUND", "No such record");
    if (cur.revision !== revision) fail("CONFLICT", "Someone changed this record since you opened it");
    ${wf && wf.transitions === "forward-one" ? `if (v.${wf.field} !== undefined && v.${wf.field} !== cur.${wf.field} && !ctx.auth.has("status.any")) fail("FAILED_PRECONDITION", "Change the status with its next step");\n    ` : ""}const set = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined));
    await assertEditable(ctx, ENTITY, cur, set);
    await validate(ctx, ENTITY, set, cur);
    await ctx.db.patch(${e.collection}, id, { ...set, revision: cur.revision + 1, updatedAt: Date.now() });
    await record(ctx, ENTITY, id, "updated", set);
  },
});

export const remove = app.mutation({
  access: "data.remove",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const cur = await ctx.db.get(${e.collection}, id);
    if (!cur) fail("NOT_FOUND", "No such record");
    await assertEditable(ctx, ENTITY, cur);
    await ctx.db.delete(${e.collection}, id);
    await record(ctx, ENTITY, id, "removed", {});
  },
});
${wf ? `
/** Changes the status (${wf.states.join(" → ")}) by one of the workflow's steps (engine/rules.ts): ${(wf.steps ?? []).map((x) => `${x.label} ${x.from} → ${x.to}${x.may ? ` (needs ${x.may})` : ""}`).join("; ") || (wf.transitions === "forward-one" ? "one step forward at a time" : "any status")}. Owners may set any status as a correction. ${wf.stamps.length ? `Entering ${wf.stamps.map((s) => `${s.state} records ${s.field}`).join("; ")}.` : ""} */
export const advance = app.mutation({
  access: "data.write",
  args: { id: s.string(), to: s.string() },
  handler: async (ctx, { id, to }) => {
    const cur = await ctx.db.get(${e.collection}, id);
    if (!cur) fail("NOT_FOUND", "No such record");
    const { counts, labels } = await lineCounts(ctx, ENTITY, cur);
    const ok = checkTransition(workflowOf(ENTITY), entitySpec(ENTITY), cur, to, canOf(ctx), counts, labels, today());
    if (!ok.ok) fail("FAILED_PRECONDITION", ok.message);
    const set = ok.set;
    await ctx.db.patch(${e.collection}, id, { ...set, revision: cur.revision + 1, updatedAt: Date.now() });
    await record(ctx, ENTITY, id, "status", { from: cur.${wf.field} ?? null, to, ...(ok.step ? { step: ok.step.label } : { correction: true }), ...set });
  },
});
` : ""}${overridable.length ? `
const OVERRIDABLE = ${JSON.stringify(overridable.map((f) => f.name))};

/** Override a calculated value, with a reason; a null value returns the field to its rule. Recorded in history. */
export const override = app.mutation({
  access: "override.write",
  args: { id: s.string(), field: s.string(), value: s.nullable(s.number()), reason: s.string({ maxLength: 500 }) },
  handler: async (ctx, { id, field, value, reason }) => {
    if (!OVERRIDABLE.includes(field)) fail("INVALID_ARGUMENT", \`\${field} cannot be overridden\`);
    if (value !== null && !reason.trim()) fail("INVALID_ARGUMENT", "An override needs a reason");
    const cur = await ctx.db.get(${e.collection}, id);
    if (!cur) fail("NOT_FOUND", "No such record");
    const set = value === null ? { [\`\${field}Override\`]: undefined, [\`\${field}OverrideReason\`]: undefined } : { [\`\${field}Override\`]: value, [\`\${field}OverrideReason\`]: reason };
    await ctx.db.patch(${e.collection}, id, { ...set, revision: cur.revision + 1, updatedAt: Date.now() });
    await record(ctx, ENTITY, id, "override", { field, value, reason });
  },
});
` : ""}
/** Migration from the workbook: owners only, idempotent by source row (a retried import adds nothing twice). */
export const importRows = app.mutation({
  access: "import.run",
  args: { rows: s.array(s.object({ sourceRow: s.string(), flags: s.array(s.string({ maxLength: 500 })), values: ${importSchema} }), { maxItems: 200 }) },
  handler: async (ctx, { rows }) => {
    let added = 0, skipped = 0;
    for (const row of rows) {
      const existing = await ctx.db.find(${e.collection}, { sourceRow: row.sourceRow }, { limit: 1 });
      if (existing.length) { skipped++; continue; }
      const clean = Object.fromEntries(Object.entries(row.values).filter(([, x]) => x !== undefined && x !== null));
      const id = await ctx.db.insert(${e.collection}, { ...clean, sourceRow: row.sourceRow, flags: row.flags, revision: 1, updatedAt: Date.now() });
      await record(ctx, ENTITY, id, "imported", { sourceRow: row.sourceRow, flags: row.flags });
      added++;
    }
    return { added, skipped };
  },
});
`;
}

function testFile(spec: ProcessSpec, name: string): string {
  return `/**
 * Behaviour of this application against the workbook it replaces. Runs against the built artifact (the same module
 * AppBoundry runs): \`npm run build && npm test\`. Generated with the application; keep it as the app evolves.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createArtifactTestApp } from "@feltdb/feltkit/testing";
import { ref } from "@feltdb/feltkit/client";
import { SPEC } from "../feltkit/_spec.ts";
import { missingFor, stepsOf } from "../feltkit/_rules.ts";

const ARTIFACT = new URL("../${name}.app", import.meta.url).pathname;
const M = JSON.parse(readFileSync(new URL("./migration.json", import.meta.url), "utf8"));
const owner = { id: "olive", roles: ["owner"] };
const editor = { id: "eddie", roles: ["editor"] };
const viewer = { id: "vera", roles: ["viewer"] };
const approver = { id: "april", roles: [${JSON.stringify(spec.roles.some((r) => r.name === "approver") ? "approver" : "owner")}] };
const q = (n: string) => ref<"query">(n);
const m = (n: string) => ref<"mutation">(n);
const coll = (entity: string) => (SPEC.entities as unknown as any[]).find((e) => e.name === entity).collection;
const same = (a: any, b: any) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)) : (a ?? "") === (b ?? "") || JSON.stringify(a) === JSON.stringify(b));

async function migrated() {
  const t = await createArtifactTestApp(ARTIFACT);
  for (const e of SPEC.entities as unknown as any[]) {
    const rows = M.records.filter((r: any) => r.entity === e.name).map((r: any) => ({ sourceRow: r.sourceRow, flags: r.flags, values: r.values }));
    for (let i = 0; i < rows.length; i += 200) await t.as(owner).mutation(m(\`\${e.collection}:importRows\`), { rows: rows.slice(i, i + 200) });
  }
  return t;
}

test("migrated records compute what the workbook computed", async () => {
  const t = await migrated();
  try {
    for (const e of SPEC.entities as unknown as any[]) {
      const rows = (await t.as(viewer).query(q(\`\${e.collection}:list\`), {})) as any[];
      assert.equal(rows.length, M.records.filter((r: any) => r.entity === e.name).length, \`\${e.label}: every row migrated\`);
      // Values whose inputs migration converted from text, or whose saved value is an error the workbook itself does not
      // compute, are reported for review by verification, not asserted here.
      for (const x of M.expectations.filter((x: any) => x.entity === e.name && !x.volatile && !x.decided && !x.inputConverted && !x.savedError)) {
        const r = rows.find((row) => String(row[e.idField ?? "sourceRow"]) === x.key);
        assert.ok(r, \`\${x.key} present\`);
        assert.ok(same(r[x.field], x.workbook), \`\${x.ref}: workbook \${JSON.stringify(x.workbook)}, application \${JSON.stringify(r[x.field])}\`);
      }
    }
    for (const r of SPEC.reports as unknown as any[]) {
      const out = (await t.as(viewer).query(q("reports:run"), { name: r.name })) as any;
      for (const x of M.reportExpectations.filter((x: any) => x.report === r.name && !x.volatile && !x.inputConverted && !x.savedError)) {
        const got = x.metric === "value" ? out.outputs.find((o: any) => o.label === x.label)?.value : out.rows.find((row: any) => row.label === x.label)?.metrics[x.metric];
        assert.ok(same(got, x.workbook), \`\${x.ref}: workbook \${JSON.stringify(x.workbook)}, application \${JSON.stringify(got)}\`);
      }
    }
  } finally { await t.close(); }
});

test("roles: viewers read only; editors write but do not remove or import", async () => {
  const t = await migrated();
  try {
    const e = (SPEC.entities as unknown as any[])[0];
    await assert.rejects(t.as(viewer).mutation(m(\`\${e.collection}:create\`), { values: {} }), { code: "FORBIDDEN" });
    const [row] = (await t.as(viewer).query(q(\`\${e.collection}:list\`), {})) as any[];
    await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:remove\`), { id: row.id }), { code: "FORBIDDEN" });
    await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:importRows\`), { rows: [] }), { code: "FORBIDDEN" });
  } finally { await t.close(); }
});

test("rules hold for new records: required, lists, references and unique identifiers", async () => {
  const t = await migrated();
  try {
    for (const e of SPEC.entities as unknown as any[]) {
      const rows = (await t.as(viewer).query(q(\`\${e.collection}:list\`), {})) as any[];
      const clean = rows.find((r) => !(r.flags ?? []).length);
      if (!clean) continue;
      const inputs = Object.fromEntries(e.fields.filter((f: any) => !f.calc && clean[f.name] !== undefined).map((f: any) => [f.name, clean[f.name]]));
      const wf = (SPEC.workflows as unknown as any[]).find((w) => w.entity === e.name);
      if (wf) { inputs[wf.field] = wf.states[0]; for (const st of wf.stamps) delete inputs[st.field]; }
      if (e.idField) {
        if (e.uniqueId) await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:create\`), { values: inputs }), { code: "CONFLICT" }, \`\${e.label}: duplicate \${e.idField} refused\`);
        const ids = rows.map((r) => r[e.idField]);
        inputs[e.idField] = typeof inputs[e.idField] === "number" ? Math.max(...ids.filter((x) => typeof x === "number")) + 1 : \`\${inputs[e.idField]}-NEW\`;
      }
      for (const f of e.fields.filter((f: any) => f.enum && f.enforceEnum && !(wf && wf.field === f.name))) await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:create\`), { values: { ...inputs, [f.name]: "Not-A-Listed-Value" } }), { code: "INVALID_ARGUMENT" }, \`\${f.label}: list enforced\`);
      for (const f of e.fields.filter((f: any) => f.reference?.enforce)) await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:create\`), { values: { ...inputs, [f.name]: "NO-SUCH-RECORD" } }), (e: any) => ["FAILED_PRECONDITION", "INVALID_ARGUMENT"].includes(e?.code), \`\${f.label}: reference enforced (a value that is no record is refused, by whichever rule checks it first: its list, its lifecycle or the reference)\`);
      for (const f of e.fields.filter((f: any) => f.required && !f.calc && !(wf && wf.field === f.name))) { const v = { ...inputs }; delete v[f.name]; await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:create\`), { values: v }), { code: "INVALID_ARGUMENT" }, \`\${f.label}: required\`); }
      const id = await t.as(editor).mutation(m(\`\${e.collection}:create\`), { values: inputs });
      const created = (await t.as(viewer).query(q(\`\${e.collection}:get\`), { id })) as any;
      for (const f of e.fields.filter((f: any) => f.calc && !f.calc.volatile)) assert.notEqual(created[f.name], undefined, \`\${f.label} computed for a new record\`);
    }
  } finally { await t.close(); }
});

test("workflow: only allowed steps, by the people allowed to take them, once complete; work can be returned; locked work stays locked", async () => {
  const t = await migrated();
  try {
    for (const wf of SPEC.workflows as unknown as any[]) {
      const e = (SPEC.entities as unknown as any[]).find((x) => x.name === wf.entity);
      const rows = (await t.as(viewer).query(q(\`\${e.collection}:list\`), {})) as any[];
      const r = rows.find((x) => x[wf.field] === wf.states[0] && !(x.flags ?? []).length) ?? rows.find((x) => x[wf.field] === wf.states[0]);
      if (!r) continue;
      const steps = stepsOf(wf);
      if (wf.transitions === "forward-one" && wf.states.length > 2 && !steps.some((s) => s.from === wf.states[0] && s.to === wf.states[2])) await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:advance\`), { id: r.id, to: wf.states[2] }), { code: "FAILED_PRECONDITION" }, "cannot skip a status");
      const counts: Record<string, number> = {};
      for (const l of (SPEC.entities as unknown as any[]).filter((x) => x.partOf?.entity === e.name)) counts[l.name] = ((await t.as(viewer).query(q(\`\${l.collection}:list\`), {})) as any[]).filter((x) => String(x[l.partOf.field]) === String(r[e.idField])).length;
      let returned = false;
      for (let cur = wf.states[0]; ;) {
        const step = steps.find((s) => s.from === cur && s.kind === "forward");
        if (!step) break;
        const now = (await t.as(viewer).query(q(\`\${e.collection}:get\`), { id: r.id })) as any;
        if (missingFor(step, e, now, counts).length) {
          await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:advance\`), { id: r.id, to: step.to }), (x: any) => x.code === "FAILED_PRECONDITION" && /First fill in/.test(x.message), \`\${step.label}: refused until complete\`);
          await t.as(owner).mutation(m(\`\${e.collection}:advance\`), { id: r.id, to: step.to });
        } else {
          if (step.may) await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:advance\`), { id: r.id, to: step.to }), { code: "FAILED_PRECONDITION" }, \`\${step.label}: needs \${step.may}\`);
          await t.as(step.may ? approver : editor).mutation(m(\`\${e.collection}:advance\`), { id: r.id, to: step.to });
        }
        const after = (await t.as(viewer).query(q(\`\${e.collection}:get\`), { id: r.id })) as any;
        assert.equal(after[wf.field], step.to);
        for (const stamp of wf.stamps.filter((s: any) => s.state === step.to)) assert.match(String(after[stamp.field]), /^\\d{4}-\\d{2}-\\d{2}$/, \`\${stamp.field} recorded at \${step.to}\`);
        if ((wf.lockedIn ?? []).includes(step.to)) await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:update\`), { id: r.id, revision: after.revision, values: {} }), { code: "FAILED_PRECONDITION" }, \`\${step.to} is locked\`);
        const back = steps.find((s) => s.from === step.to && s.kind === "return");
        if (back && !returned) {
          if (back.may) await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:advance\`), { id: r.id, to: back.to }), { code: "FAILED_PRECONDITION" }, \`\${back.label}: needs \${back.may}\`);
          await t.as(back.may ? approver : editor).mutation(m(\`\${e.collection}:advance\`), { id: r.id, to: back.to });
          assert.equal(((await t.as(viewer).query(q(\`\${e.collection}:get\`), { id: r.id })) as any)[wf.field], back.to, "returned for correction");
          returned = true;
          cur = back.to;
          continue;
        }
        cur = step.to;
      }
      await t.as(owner).mutation(m(\`\${e.collection}:advance\`), { id: r.id, to: wf.states[0] });
    }
  } finally { await t.close(); }
});

test("settings drive the rules; overrides are explicit and owners-only", async () => {
  const t = await migrated();
  try {
    for (const p of (SPEC.parameters as unknown as any[]).filter((x) => typeof x.value === "number")) {
      await assert.rejects(t.as(editor).mutation(m("settings:set"), { name: p.name, value: p.value }), { code: "FORBIDDEN" });
      await t.as(owner).mutation(m("settings:set"), { name: p.name, value: p.value });
    }
    for (const e of SPEC.entities as unknown as any[]) for (const f of e.fields.filter((f: any) => f.overridable)) {
      const [r] = (await t.as(viewer).query(q(\`\${e.collection}:list\`), {})) as any[];
      await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:override\`), { id: r.id, field: f.name, value: 1, reason: "x" }), { code: "FORBIDDEN" });
      await t.as(owner).mutation(m(\`\${e.collection}:override\`), { id: r.id, field: f.name, value: 12345, reason: "agreed price" });
      assert.equal(((await t.as(viewer).query(q(\`\${e.collection}:get\`), { id: r.id })) as any)[f.name], 12345);
      await t.as(owner).mutation(m(\`\${e.collection}:override\`), { id: r.id, field: f.name, value: null, reason: "" });
      assert.notEqual(((await t.as(viewer).query(q(\`\${e.collection}:get\`), { id: r.id })) as any)[f.name], 12345);
    }
  } finally { await t.close(); }
});
`;
}

function readme(spec: ProcessSpec, name: string, opts: { specVersion: number; specDigest: string; generator: string }) {
  return `# ${spec.app.title}

${spec.app.purpose}

Generated by Spreadsheet Intelligence (${opts.generator}) from process specification version ${opts.specVersion}
(sha256 \`${opts.specDigest}\`), reconstructed from \`${spec.source.workbook}\` (sha256 \`${spec.source.sha256}\`).

This is an ordinary FeltKit application. It is yours: it does not call Spreadsheet Intelligence, and it runs on its own.

## Run it

\`\`\`bash
npm install
npm run build          # feltkit build --target appboundry → ${name}.app
npm test               # behaviour against the workbook it replaces (tests/behavior.test.ts)
npx @appport/appboundry run ${name}.app --state ./state
\`\`\`

## What it does

${spec.entities.map((e) => `- **${e.label}** (${e.fields.length} fields)${e.fields.filter((f) => f.calc).length ? `: ${e.fields.filter((f) => f.calc).map((f) => `${f.label} = ${f.calc!.explain}`).join("; ")}` : ""}`).join("\n")}
${spec.workflows.map((w) => `- Statuses: ${w.states.join(" → ")}${w.transitions === "forward-one" ? " (one step at a time; owners may set any)" : ""}`).join("\n")}
${spec.reports.map((r) => `- Report: ${r.label}`).join("\n")}

## Roles

${spec.roles.map((r) => `- ${r.label}: ${r.may.join(", ")}`).join("\n")}

## Assumptions approved with the specification

${spec.assumptions.map((a) => `- ${a.question} → ${a.resolution} (${a.by})`).join("\n") || "None."}
`;
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
