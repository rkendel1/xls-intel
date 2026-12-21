/**
 * Spec → a complete FeltKit application (source files). Deterministic: the same spec and migration plan always produce
 * the same files. Nothing is added that the spec does not say; the calculation runtime is Spreadsheet Intelligence's
 * own verified engine (engine/calc.ts, engine/runtime.ts), copied unchanged except for their import line.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MigrationPlan } from "../engine/migrate.ts";
import { sha256 } from "../engine/sha256.ts";
import type { ProcessSpec, SpecEntity, SpecField } from "../engine/spec.ts";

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
const NUMERIC = new Set(["number", "integer", "currency", "percent"]);

function schemaFor(f: SpecField): string {
  if (NUMERIC.has(f.type)) return "s.optional(s.number())";
  if (f.type === "boolean") return "s.optional(s.boolean())";
  return "s.optional(s.string({ maxLength: 2000 }))";
}

/** The runtime's view of the spec: only what computation needs. */
export function runtimeSpec(spec: ProcessSpec) {
  return {
    entities: spec.entities.map((e) => ({ name: e.name, collection: e.collection, label: e.label, idField: e.idField, uniqueId: e.uniqueId, fields: e.fields.map((f) => ({ name: f.name, label: f.label, type: f.type, required: f.required, ...(f.enum ? { enum: f.enum, enforceEnum: Boolean(f.enforceEnum) } : {}), ...(f.reference ? { reference: f.reference } : {}), ...(f.calc ? { calc: { expr: f.calc.expr, explain: f.calc.explain, formula: f.calc.formula, volatile: f.calc.volatile } } : {}), ...(f.overridable ? { overridable: true } : {}), ...(f.identifier ? { identifier: true } : {}) })) })),
    parameters: spec.parameters.map((p) => ({ name: p.name, label: p.label, value: p.value })),
    workflows: spec.workflows,
    reports: spec.reports,
    roles: spec.roles,
  };
}

export function generate(spec: ProcessSpec, plan: MigrationPlan, opts: { specVersion: number; specDigest: string; generator: string }): Generated {
  const files: { path: string; content: string }[] = [];
  const add = (path: string, content: string) => files.push({ path, content });
  const name = spec.app.name;
  const deps = dependencyVersions();
  const calcSrc = readFileSync(join(ENGINE, "calc.ts"), "utf8");
  const runtimeSrc = readFileSync(join(ENGINE, "runtime.ts"), "utf8");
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
  add("feltkit/_spec.ts", `/** The approved process specification this application implements (version ${opts.specVersion}, sha256 ${opts.specDigest}). Generated; change the spec, not this file. */\nexport const SPEC = ${J(rt)} as const;\n\nexport const SPEC_VERSION = ${opts.specVersion};\nexport const SPEC_DIGEST = ${JSON.stringify(opts.specDigest)};\n`);
  const collections = spec.entities.map((e) => {
    const fields = e.fields.filter((f) => !f.calc).map((f) => `    ${f.name}: ${schemaFor(f)},`);
    const overrides = e.fields.filter((f) => f.overridable).flatMap((f) => [`    ${f.name}Override: s.optional(s.number()),`, `    ${f.name}OverrideReason: s.optional(s.string({ maxLength: 500 })),`]);
    const opt = [e.uniqueId && e.idField ? `unique: [[${JSON.stringify(e.idField)}]]` : "", `indexes: [{ fields: ["sourceRow"] }${e.fields.filter((f) => f.reference || f.enum).map((f) => `, { fields: [${JSON.stringify(f.name)}] }`).join("")}]`].filter(Boolean).join(", ");
    return `/** ${e.label}: from ${e.source.sheet}!${e.source.range}. */\nexport const ${e.collection} = app.collection(\n  ${JSON.stringify(e.collection)},\n  {\n${[...fields, ...overrides].join("\n")}\n    sourceRow: s.optional(s.string()),\n    flags: s.optional(s.array(s.string({ maxLength: 500 }), { maxItems: 50 })),\n    revision: s.integer(),\n    updatedAt: s.number(),\n  },\n  { ${opt} },\n);`;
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
    owner: ["data.read", "data.write", "data.remove", "settings.write", "override.write", "status.any", "import.run"],
    editor: ["data.read", "data.write"],
    viewer: ["data.read"],
  },
  dev: {
    users: [
      { id: "olive", name: "Olive Owner", roles: ["owner"] },
      { id: "eddie", name: "Eddie Editor", roles: ["editor"] },
      { id: "vera", name: "Vera Viewer", roles: ["viewer"] },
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
import { SPEC } from "./_spec.js";

void app;
export const COLLECTIONS: Record<string, any> = { ${spec.entities.map((e) => `${JSON.stringify(e.name)}: ${e.collection}`).join(", ")} };
export const LIMIT = 5000;

export function entitySpec(name: string): any {
  const e = (SPEC.entities as any[]).find((x) => x.name === name);
  if (!e) fail("NOT_FOUND", \`No entity \${name}\`);
  return e;
}

export async function params(ctx: any): Promise<Record<string, any>> {
  const stored = await ctx.db.find(settings, {}, { limit: 500 });
  const out: Record<string, any> = {};
  for (const p of SPEC.parameters as any[]) {
    const s = stored.find((x: any) => x.name === p.name);
    out[p.name] = s ? (s.num ?? s.text ?? null) : p.value;
  }
  return out;
}

/** All records and a computer over them: lookups and totals span tables, as the workbook's formulas did. */
export async function computer(ctx: any): Promise<{ c: Computer; data: Record<string, Rec[]> }> {
  const data: Record<string, Rec[]> = {};
  for (const e of SPEC.entities as any[]) data[e.name] = await ctx.db.find(COLLECTIONS[e.name], {}, { limit: LIMIT });
  return { c: new Computer(SPEC as any, data, await params(ctx), Date.now()), data };
}

const NUMERIC = new Set(["number", "integer", "currency", "percent"]);
const today = () => new Date(Date.now()).toISOString().slice(0, 10);
export { today };

/** Checks a create or update against the specification's rules. \`existing\` is the record being updated. */
export async function validate(ctx: any, entity: string, values: Record<string, any>, existing: Rec | null) {
  const e = entitySpec(entity);
  const merged: Record<string, any> = { ...(existing ?? {}), ...values };
  for (const f of e.fields as any[]) {
    if (f.calc) { if (f.name in values) fail("INVALID_ARGUMENT", \`\${f.label} is calculated; it cannot be set\`); continue; }
    const v = merged[f.name];
    const blank = v === undefined || v === null || v === "";
    if (blank) { if (f.required) fail("INVALID_ARGUMENT", \`\${f.label} is required\`); continue; }
    if (!(f.name in values)) continue;
    if (NUMERIC.has(f.type) && typeof v !== "number") fail("INVALID_ARGUMENT", \`\${f.label} must be a number\`);
    if (f.type === "integer" && !Number.isInteger(v)) fail("INVALID_ARGUMENT", \`\${f.label} must be a whole number\`);
    if (f.type === "date" && !/^\\d{4}-\\d{2}-\\d{2}$/.test(String(v))) fail("INVALID_ARGUMENT", \`\${f.label} must be a date (YYYY-MM-DD)\`);
    if (f.enum && f.enforceEnum && !f.enum.includes(v)) fail("INVALID_ARGUMENT", \`\${f.label} must be one of \${f.enum.join(", ")}\`);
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

export const list = app.query({ access: "data.read", handler: () => (SPEC.reports as any[]).map((r) => ({ name: r.name, label: r.label })) });

export const run = app.query({
  access: "data.read",
  args: { name: s.string() },
  handler: async (ctx, { name }) => {
    const r = (SPEC.reports as any[]).find((x) => x.name === name);
    if (!r) fail("NOT_FOUND", \`No report \${name}\`);
    const { c } = await computer(ctx);
    return {
      name: r.name,
      label: r.label,
      rows: r.rows.map((row: any) => ({ label: row.label, metrics: Object.fromEntries(row.metrics.map((m: any) => [m.name, c.evaluate(m.expr)])) })),
      columns: (r.rows[0]?.metrics ?? []).map((m: any) => ({ name: m.name, label: m.label })),
      outputs: r.outputs.map((o: any) => ({ label: o.label, value: c.evaluate(o.expr) })),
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
  handler: async (ctx) => { const p = await params(ctx); return (SPEC.parameters as any[]).map((x) => ({ name: x.name, label: x.label, value: p[x.name], initial: x.value })); },
});

export const set = app.mutation({
  access: "settings.write",
  args: { name: s.string(), value: s.union([s.number(), s.string({ maxLength: 500 })]) },
  handler: async (ctx, { name, value }) => {
    const p = (SPEC.parameters as any[]).find((x) => x.name === name);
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
  handler: () => ({ title: ${JSON.stringify(spec.app.title)}, purpose: ${JSON.stringify(spec.app.purpose)}, specVersion: SPEC_VERSION, specDigest: SPEC_DIGEST, source: ${J(spec.source)}, entities: (SPEC.entities as any[]).map((e) => ({ name: e.name, label: e.label, fields: e.fields })), workflows: SPEC.workflows, roles: SPEC.roles }),
});
`);

  // ---- Frontend ---------------------------------------------------------------------------------------------------
  add("src/main.tsx", FRONTEND);

  // ---- Tests the customer keeps ------------------------------------------------------------------------------------
  add("tests/migration.json", J({ records: plan.records, expectations: plan.expectations, reportExpectations: plan.reportExpectations }) + "\n");
  add("tests/behavior.test.ts", testFile(spec, name));
  add("README.md", readme(spec, name, opts));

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
import { computer, record, today, validate } from "./_logic.js";
${wf ? 'import { SPEC } from "./_spec.js";\n' : ""}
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
    ${wf ? `if (v.${wf.field} !== undefined && v.${wf.field} !== null && !ctx.auth.has("status.any") && v.${wf.field} !== ${JSON.stringify(wf.states[0])}) fail("FAILED_PRECONDITION", "New records start at ${wf.states[0]}");\n    ` : ""}const clean = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== null && x !== ""));
    ${wf ? `if (clean.${wf.field} === undefined) clean.${wf.field} = ${JSON.stringify(wf.states[0])};\n    ` : ""}await validate(ctx, ENTITY, clean, null);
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
    await ctx.db.delete(${e.collection}, id);
    await record(ctx, ENTITY, id, "removed", {});
  },
});
${wf ? `
const WORKFLOW = (SPEC.workflows as any[]).find((w) => w.entity === ENTITY)!;

/** The next status (${wf.states.join(" → ")}). ${wf.transitions === "forward-one" ? "One step forward at a time; owners may set any status." : "Any status."} ${wf.stamps.length ? `Entering ${wf.stamps.map((s) => `${s.state} records ${s.field}`).join("; ")}.` : ""} */
export const advance = app.mutation({
  access: "data.write",
  args: { id: s.string(), to: s.string() },
  handler: async (ctx, { id, to }) => {
    const cur = await ctx.db.get(${e.collection}, id);
    if (!cur) fail("NOT_FOUND", "No such record");
    const states: string[] = WORKFLOW.states;
    if (!states.includes(to)) fail("INVALID_ARGUMENT", \`\${to} is not a status\`);
    const from = states.indexOf(cur.${wf.field} ?? "");
    const next = states[from + 1];
    if (WORKFLOW.transitions === "forward-one" && to !== next && !ctx.auth.has("status.any")) fail("FAILED_PRECONDITION", next ? \`The next status is \${next}\` : "This is the last status");
    const set: Record<string, unknown> = { ${wf.field}: to };
    for (const st of WORKFLOW.stamps) if (st.state === to && !cur[st.field]) set[st.field] = today();
    await ctx.db.patch(${e.collection}, id, { ...set, revision: cur.revision + 1, updatedAt: Date.now() });
    await record(ctx, ENTITY, id, "status", { from: cur.${wf.field} ?? null, to, ...set });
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

const ARTIFACT = new URL("../${name}.app", import.meta.url).pathname;
const M = JSON.parse(readFileSync(new URL("./migration.json", import.meta.url), "utf8"));
const owner = { id: "olive", roles: ["owner"] };
const editor = { id: "eddie", roles: ["editor"] };
const viewer = { id: "vera", roles: ["viewer"] };
const q = (n: string) => ref<"query">(n);
const m = (n: string) => ref<"mutation">(n);
const coll = (entity: string) => (SPEC.entities as any[]).find((e) => e.name === entity).collection;
const same = (a: any, b: any) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)) : (a ?? "") === (b ?? "") || JSON.stringify(a) === JSON.stringify(b));

async function migrated() {
  const t = await createArtifactTestApp(ARTIFACT);
  for (const e of SPEC.entities as any[]) {
    const rows = M.records.filter((r: any) => r.entity === e.name).map((r: any) => ({ sourceRow: r.sourceRow, flags: r.flags, values: r.values }));
    for (let i = 0; i < rows.length; i += 200) await t.as(owner).mutation(m(\`\${e.collection}:importRows\`), { rows: rows.slice(i, i + 200) });
  }
  return t;
}

test("migrated records compute what the workbook computed", async () => {
  const t = await migrated();
  try {
    for (const e of SPEC.entities as any[]) {
      const rows = (await t.as(viewer).query(q(\`\${e.collection}:list\`), {})) as any[];
      assert.equal(rows.length, M.records.filter((r: any) => r.entity === e.name).length, \`\${e.label}: every row migrated\`);
      for (const x of M.expectations.filter((x: any) => x.entity === e.name && !x.volatile)) {
        const r = rows.find((row) => String(row[e.idField ?? "sourceRow"]) === x.key);
        assert.ok(r, \`\${x.key} present\`);
        assert.ok(same(r[x.field], x.workbook), \`\${x.ref}: workbook \${JSON.stringify(x.workbook)}, application \${JSON.stringify(r[x.field])}\`);
      }
    }
    for (const r of SPEC.reports as any[]) {
      const out = (await t.as(viewer).query(q("reports:run"), { name: r.name })) as any;
      for (const x of M.reportExpectations.filter((x: any) => x.report === r.name)) {
        const got = x.metric === "value" ? out.outputs.find((o: any) => o.label === x.label)?.value : out.rows.find((row: any) => row.label === x.label)?.metrics[x.metric];
        assert.ok(same(got, x.workbook), \`\${x.ref}: workbook \${JSON.stringify(x.workbook)}, application \${JSON.stringify(got)}\`);
      }
    }
  } finally { await t.close(); }
});

test("roles: viewers read only; editors write but do not remove or import", async () => {
  const t = await migrated();
  try {
    const e = (SPEC.entities as any[])[0];
    await assert.rejects(t.as(viewer).mutation(m(\`\${e.collection}:create\`), { values: {} }), { code: "FORBIDDEN" });
    const [row] = (await t.as(viewer).query(q(\`\${e.collection}:list\`), {})) as any[];
    await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:remove\`), { id: row.id }), { code: "FORBIDDEN" });
    await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:importRows\`), { rows: [] }), { code: "FORBIDDEN" });
  } finally { await t.close(); }
});

test("rules hold for new records: required, lists, references and unique identifiers", async () => {
  const t = await migrated();
  try {
    for (const e of SPEC.entities as any[]) {
      const rows = (await t.as(viewer).query(q(\`\${e.collection}:list\`), {})) as any[];
      const clean = rows.find((r) => !(r.flags ?? []).length);
      if (!clean) continue;
      const inputs = Object.fromEntries(e.fields.filter((f: any) => !f.calc && clean[f.name] !== undefined).map((f: any) => [f.name, clean[f.name]]));
      const wf = (SPEC.workflows as any[]).find((w) => w.entity === e.name);
      if (wf) { inputs[wf.field] = wf.states[0]; for (const st of wf.stamps) delete inputs[st.field]; }
      if (e.idField) {
        if (e.uniqueId) await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:create\`), { values: inputs }), { code: "CONFLICT" }, \`\${e.label}: duplicate \${e.idField} refused\`);
        inputs[e.idField] = \`\${inputs[e.idField]}-NEW\`;
      }
      for (const f of e.fields.filter((f: any) => f.enum && f.enforceEnum && !(wf && wf.field === f.name))) await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:create\`), { values: { ...inputs, [f.name]: "Not-A-Listed-Value" } }), { code: "INVALID_ARGUMENT" }, \`\${f.label}: list enforced\`);
      for (const f of e.fields.filter((f: any) => f.reference?.enforce)) await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:create\`), { values: { ...inputs, [f.name]: "NO-SUCH-RECORD" } }), { code: "FAILED_PRECONDITION" }, \`\${f.label}: reference enforced\`);
      for (const f of e.fields.filter((f: any) => f.required && !f.calc)) { const v = { ...inputs }; delete v[f.name]; await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:create\`), { values: v }), { code: "INVALID_ARGUMENT" }, \`\${f.label}: required\`); }
      const id = await t.as(editor).mutation(m(\`\${e.collection}:create\`), { values: inputs });
      const created = (await t.as(viewer).query(q(\`\${e.collection}:get\`), { id })) as any;
      for (const f of e.fields.filter((f: any) => f.calc && !f.calc.volatile)) assert.notEqual(created[f.name], undefined, \`\${f.label} computed for a new record\`);
    }
  } finally { await t.close(); }
});

test("workflow: one step at a time, dates recorded, owners may set any status", async () => {
  const t = await migrated();
  try {
    for (const wf of SPEC.workflows as any[]) {
      const e = (SPEC.entities as any[]).find((x) => x.name === wf.entity);
      const rows = (await t.as(viewer).query(q(\`\${e.collection}:list\`), {})) as any[];
      const r = rows.find((x) => x[wf.field] === wf.states[0] && !(x.flags ?? []).length) ?? rows.find((x) => x[wf.field] === wf.states[0]);
      if (!r) continue;
      if (wf.transitions === "forward-one" && wf.states.length > 2) await assert.rejects(t.as(editor).mutation(m(\`\${e.collection}:advance\`), { id: r.id, to: wf.states[2] }), { code: "FAILED_PRECONDITION" }, "cannot skip a status");
      for (const st of wf.states.slice(1)) {
        await t.as(editor).mutation(m(\`\${e.collection}:advance\`), { id: r.id, to: st });
        const now = (await t.as(viewer).query(q(\`\${e.collection}:get\`), { id: r.id })) as any;
        assert.equal(now[wf.field], st);
        for (const stamp of wf.stamps.filter((s: any) => s.state === st)) assert.match(String(now[stamp.field]), /^\\d{4}-\\d{2}-\\d{2}$/, \`\${stamp.field} recorded at \${st}\`);
      }
      await t.as(owner).mutation(m(\`\${e.collection}:advance\`), { id: r.id, to: wf.states[0] });
    }
  } finally { await t.close(); }
});

test("settings drive the rules; overrides are explicit and owners-only", async () => {
  const t = await migrated();
  try {
    for (const p of (SPEC.parameters as any[]).filter((x) => typeof x.value === "number")) {
      await assert.rejects(t.as(editor).mutation(m("settings:set"), { name: p.name, value: p.value }), { code: "FORBIDDEN" });
      await t.as(owner).mutation(m("settings:set"), { name: p.name, value: p.value });
    }
    for (const e of SPEC.entities as any[]) for (const f of e.fields.filter((f: any) => f.overridable)) {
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

const FRONTEND = `/**
 * The application's screens, driven by its specification: a table per record type (calculated columns included),
 * forms that follow the rules, the status workflow, overrides, reports, settings and history.
 */
import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { browserTokenStore, createClient, ref } from "@feltdb/feltkit/client";
import { SPEC } from "../feltkit/_spec";

// One-click sign-in from Spreadsheet Intelligence: #session=<token> is stored once and removed from the address bar
// (a URL fragment never reaches the server).
{
  const hit = /[#&]session=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (hit) { browserTokenStore("app-session").set(hit[1]); history.replaceState(null, "", location.pathname + location.search); }
}
const client = createClient({ session: "bearer", tokens: browserTokenStore("app-session") });
const q = (n: string, a: any = {}) => client.query(ref<"query">(n), a) as Promise<any>;
const m = (n: string, a: any = {}) => client.mutation(ref<"mutation">(n), a) as Promise<any>;
const ENTITIES = SPEC.entities as any[];

const show = (v: any, type?: string) => {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "object" && "err" in v) return v.err;
  if (typeof v === "number") return type === "currency" ? v.toFixed(2) : type === "percent" ? \`\${Math.round(v * 10000) / 100}%\` : String(Math.round(v * 1e6) / 1e6);
  return String(v);
};

function SignIn({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  return (
    <div className="card narrow">
      <h1>{(SPEC as any).reports ? document.title : ""}</h1>
      <p>Open this app from Spreadsheet Intelligence to sign in, or paste the access key you were given.</p>
      <input placeholder="Access key" value={token} onChange={(e) => setToken(e.target.value)} />
      <button onClick={async () => { try { browserTokenStore("app-session").set(token.trim()); await client.session(); onDone(); } catch (e: any) { setError(e.message); } }}>Sign in</button>
      <details><summary>Development</summary>{["olive", "eddie", "vera"].map((u) => <button key={u} onClick={async () => { try { await client.signInAsDevUser(u); onDone(); } catch (e: any) { setError(e.message); } }}>{u}</button>)}</details>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function Table({ entity }: { entity: any }) {
  const [rows, setRows] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Record<string, any>>({});
  const [history, setHistory] = useState<any[] | null>(null);
  const wf = (SPEC.workflows as any[]).find((w) => w.entity === entity.name);
  const load = () => q(\`\${entity.collection}:list\`).then(setRows, (e) => setError(e.message));
  useEffect(() => { load(); setDraft({}); setHistory(null); }, [entity.name]);
  const run = async (f: () => Promise<any>) => { setError(""); try { await f(); await load(); } catch (e: any) { setError(e.message); } };
  const inputs = entity.fields.filter((f: any) => !f.calc && !(wf && wf.stamps.some((s: any) => s.field === f.name)));
  const parse = (f: any, v: string) => (v === "" ? undefined : ["number", "integer", "currency", "percent"].includes(f.type) ? Number(v) : v);
  return (
    <div>
      {error && <p className="error">{error}</p>}
      <div className="scroll"><table>
        <thead><tr>{entity.fields.map((f: any) => <th key={f.name} title={f.calc ? \`= \${f.calc.explain}\` : ""}>{f.label}{f.calc ? " ƒ" : ""}</th>)}<th /></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id} className={(r.flags ?? []).length ? "flagged" : ""} title={(r.flags ?? []).join("\\n")}>
            {entity.fields.map((f: any) => <td key={f.name} className={f.overridable && r[\`\${f.name}Override\`] !== undefined ? "override" : ""} title={f.overridable && r[\`\${f.name}OverrideReason\`] ? r[\`\${f.name}OverrideReason\`] : undefined}>{show(r[f.name], f.type)}</td>)}
            <td className="actions">
              {wf && wf.states[wf.states.indexOf(r[wf.field]) + 1] && <button onClick={() => run(() => m(\`\${entity.collection}:advance\`, { id: r.id, to: wf.states[wf.states.indexOf(r[wf.field]) + 1] }))}>→ {wf.states[wf.states.indexOf(r[wf.field]) + 1]}</button>}
              {entity.fields.filter((f: any) => f.overridable).map((f: any) => <button key={f.name} onClick={() => { const v = prompt(\`Override \${f.label} (empty clears)\`); if (v === null) return; const reason = v === "" ? "" : prompt("Reason") ?? ""; run(() => m(\`\${entity.collection}:override\`, { id: r.id, field: f.name, value: v === "" ? null : Number(v), reason })); }}>override {f.label}</button>)}
              <button onClick={() => q("activity:of", { entity: entity.name, id: r.id }).then(setHistory, (e) => setError(e.message))}>history</button>
            </td>
          </tr>))}</tbody>
      </table></div>
      <h3>New {entity.label.replace(/s$/, "").toLowerCase()}</h3>
      <div className="form">{inputs.map((f: any) => (
        <label key={f.name}>{f.label}{f.required ? " *" : ""}
          {f.enum ? <select value={draft[f.name] ?? ""} onChange={(e) => setDraft({ ...draft, [f.name]: e.target.value || undefined })}><option value="" />{f.enum.map((x: string) => <option key={x}>{x}</option>)}</select>
            : <input type={f.type === "date" ? "date" : ["number", "integer", "currency", "percent"].includes(f.type) ? "number" : "text"} value={draft[f.name] ?? ""} onChange={(e) => setDraft({ ...draft, [f.name]: parse(f, e.target.value) })} />}
        </label>))}
        <button onClick={() => run(async () => { await m(\`\${entity.collection}:create\`, { values: draft }); setDraft({}); })}>Add</button>
      </div>
      {history && <div className="card"><h3>History</h3><ol>{history.map((h: any) => <li key={h.seq}>{h.type} by {h.actor?.id ?? "?"}: <code>{JSON.stringify(h.data)}</code></li>)}</ol></div>}
    </div>
  );
}

function Reports() {
  const [out, setOut] = useState<any[]>([]);
  useEffect(() => { Promise.all((SPEC.reports as any[]).map((r) => q("reports:run", { name: r.name }))).then(setOut); }, []);
  return <div>{out.map((r) => (
    <div key={r.name} className="card"><h3>{r.label}</h3>
      <table><thead><tr><th />{r.columns.map((c: any) => <th key={c.name}>{c.label}</th>)}</tr></thead>
        <tbody>{r.rows.map((row: any) => <tr key={row.label}><td>{row.label}</td>{r.columns.map((c: any) => <td key={c.name}>{show(row.metrics[c.name])}</td>)}</tr>)}</tbody></table>
      {r.outputs.map((o: any) => <p key={o.label}><b>{o.label}</b>: {show(o.value)}</p>)}
    </div>))}</div>;
}

function Settings() {
  const [list, setList] = useState<any[]>([]);
  const [error, setError] = useState("");
  const load = () => q("settings:list").then(setList);
  useEffect(() => { load(); }, []);
  return <div className="card">{error && <p className="error">{error}</p>}{list.map((p) => (
    <p key={p.name}>{p.label}: <input defaultValue={p.value} onBlur={(e) => m("settings:set", { name: p.name, value: typeof p.initial === "number" ? Number(e.target.value) : e.target.value }).then(load, (x) => setError(x.message))} /></p>))}</div>;
}

function App() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [tab, setTab] = useState<string>(ENTITIES[0]?.name ?? "reports");
  useEffect(() => { client.session().then((s: any) => setSignedIn(Boolean(s?.principal)), () => setSignedIn(false)); }, []);
  const entity = useMemo(() => ENTITIES.find((e) => e.name === tab), [tab]);
  if (signedIn === null) return null;
  if (!signedIn) return <SignIn onDone={() => setSignedIn(true)} />;
  return (
    <div className="page">
      <nav>{ENTITIES.map((e) => <button key={e.name} className={tab === e.name ? "on" : ""} onClick={() => setTab(e.name)}>{e.label}</button>)}
        {(SPEC.reports as any[]).length > 0 && <button className={tab === "reports" ? "on" : ""} onClick={() => setTab("reports")}>Reports</button>}
        <button className={tab === "settings" ? "on" : ""} onClick={() => setTab("settings")}>Settings</button>
        <button onClick={async () => { await client.signOut().catch(() => {}); browserTokenStore("app-session").set(null); setSignedIn(false); }}>Sign out</button></nav>
      {entity ? <Table entity={entity} /> : tab === "reports" ? <Reports /> : <Settings />}
    </div>
  );
}

const style = document.createElement("style");
style.textContent = \`body{font:14px system-ui;margin:0;color:#1d2430} .page{padding:16px} nav{display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap} button{padding:5px 10px;border:1px solid #c7ced8;background:#fff;border-radius:6px;cursor:pointer} button.on{background:#1d2430;color:#fff} .scroll{overflow:auto} table{border-collapse:collapse;font-size:13px} td,th{border-bottom:1px solid #e3e7ec;padding:4px 8px;text-align:left;white-space:nowrap} tr.flagged{background:#fff7e0} td.override{background:#fde8e8} .form{display:flex;flex-wrap:wrap;gap:8px;align-items:end} label{display:flex;flex-direction:column;font-size:12px} .error{color:#b00020} .card{border:1px solid #e3e7ec;border-radius:8px;padding:12px;margin:12px 0} .narrow{max-width:420px;margin:60px auto} input,select{padding:4px}\`;
document.head.appendChild(style);
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
`;
