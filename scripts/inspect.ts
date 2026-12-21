// Print a workbook's inventory summary: node scripts/inspect.ts <file>
import { readFileSync } from "node:fs";
import { inspect } from "../engine/inspect.ts";
const file = process.argv[2];
const inv = inspect(new Uint8Array(readFileSync(file)), file.split("/").pop()!);
const brief = { ...inv, sheets: inv.sheets.map((s) => ({ ...s, cells: `${s.cells.length} cells` })), formulas: `${inv.formulas.length} formulas` };
console.log(JSON.stringify(process.argv[3] === "--full" ? inv : brief, null, 1));
