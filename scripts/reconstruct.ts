// Print a workbook's reconstruction: node scripts/reconstruct.ts <file>
import { readFileSync } from "node:fs";
import { understand } from "../engine/macro-evidence.ts";
const file = process.argv[2];
const { rec: r } = understand(new Uint8Array(readFileSync(file)), file.split("/").pop()!);
console.log(r.stats);
for (const f of r.findings) console.log(f.classification.padEnd(9), f.category.padEnd(13), f.title, "|", f.statement.slice(0, 220));
console.log("--- unknowns");
for (const u of r.unknowns) console.log(u.impact, "|", u.question);
console.log("--- model");
console.log(r.model.purpose);
for (const e of r.model.entities) console.log(e.name, e.idField, e.fields.map((f) => f.name + ":" + f.type + (f.reference ? "->" + f.reference.entity : "") + (f.calc ? "=calc" : "") + (f.required ? "!" : "")).join(" "));
for (const e of r.model.entities) for (const f of e.fields) if (f.calc) console.log("  ", e.name + "." + f.name, "=", f.calc.explain);
console.log(JSON.stringify(r.model.workflows));
console.log(JSON.stringify(r.model.parameters));
console.log(JSON.stringify(r.model.reports.map((x) => ({ rows: x.rows.map((r) => r.label + ":" + r.metrics.map((m) => m.name).join(",")), outputs: x.outputs.map((o) => o.label) }))));
