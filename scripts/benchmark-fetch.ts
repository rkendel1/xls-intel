/**
 * Downloads a benchmark's workbooks from their publisher and checks each against the manifest:
 *   node scripts/benchmark-fetch.ts benchmark/accounting/manifest.json <folder outside the repository>
 * The files belong to their publisher and are not in this repository. One that changed or is gone is reported, not replaced.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
const [file, to] = process.argv.slice(2);
if (!file || !to) { console.error("usage: node scripts/benchmark-fetch.ts <manifest.json> <folder>"); process.exit(2); }
if (!relative(process.cwd(), resolve(to)).startsWith("..")) { console.error("Choose a folder outside the repository: these files may not be redistributed."); process.exit(2); }
mkdirSync(to, { recursive: true });
const { entries } = JSON.parse(readFileSync(file, "utf8")), problems: string[] = [], sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const queue = [...entries];
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let e = queue.shift(); e; e = queue.shift()) {
    const path = join(to, e.file);
    if (existsSync(path) && sha(readFileSync(path)) === e.sha256) continue;
    try {
      const r = await fetch(e.download); if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (sha(bytes) !== e.sha256) throw new Error("the publisher's file is not the one measured (its checksum changed)");
      writeFileSync(path, bytes);
    } catch (x) { problems.push(`${e.id} ${e.title}: ${(x as Error).message}`); }
  }
}));
console.log(`${entries.length - problems.length} of ${entries.length} workbooks present and unchanged`);
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
