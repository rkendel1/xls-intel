/**
 * Writes fixtures/google-orders.xlsx: a small order list in the shape Google Sheets gives an .xlsx export when the
 * sheet uses functions Excel lacks (engine/google.ts describes the format and its sources). Synthetic data. It is
 * not a file Google wrote: none with Google-only functions was available, so this stands for one, and the format
 * is the documented one. Run: node fixtures/build_google_export.ts
 */
import { writeFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";

type Cell = null | number | string | { f: string; v: number | string | boolean };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const col = (n: number) => { let s = ""; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const google = (formula: string, shown: number | string | boolean): Cell =>
  ({ f: `IFERROR(__xludf.DUMMYFUNCTION("${formula.replace(/"/g, '""')}"),${typeof shown === "string" ? `"${shown}"` : typeof shown === "boolean" ? (shown ? "TRUE" : "FALSE") : shown})`, v: shown });
const spilled = (shown: number | string) => google('"COMPUTED_VALUE"', shown);

const orders: [string, string, string, number, number][] = [
  ["SO-1001", "Harbour Cafe", "orders@harbourcafe.example", 12, 18.5],
  ["SO-1002", "Northside Bakery", "northside.bakery.example", 40, 4.25],
  ["SO-1003", "Green Grocer Co", "buy@greengrocer.example", 6, 72],
  ["SO-1004", "Harbour Cafe", "orders@harbourcafe.example", 30, 18.5],
  ["SO-1005", "Pier Kiosk", "pier@kiosk.example", 3, 9.9],
  ["SO-1006", "Green Grocer Co", "buy@greengrocer.example", 18, 72],
];
const emailOk = (e: string) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(e);
const rows: Cell[][] = [["Order ID", "Customer", "Email", "Qty", "Unit Price", "Total", "Email OK"]];
orders.forEach(([id, c, e, q, p], i) => {
  const r = i + 2;
  rows.push([id, c, e, q, p, { f: `D${r}*E${r}`, v: Math.round(q * p * 100) / 100 }, google(`REGEXMATCH(C${r}, "^[^@\\s]+@[^@\\s]+\\.[a-z]{2,}$")`, emailOk(e))]);
});
const big = orders.filter(([, , , q, p]) => q * p > 500).map(([id]) => id);
const summary: Cell[][] = [["Large orders (over 500)"], [google("FILTER(Orders!A2:A7, Orders!F2:F7>500)", big[0])], ...big.slice(1).map((id) => [spilled(id)])];

function sheetXml(rs: Cell[][]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rs.map((row, r) => `<row r="${r + 1}">${row.map((c, i) => {
    const ref = `${col(i + 1)}${r + 1}`;
    if (c === null) return "";
    if (typeof c === "number") return `<c r="${ref}"><v>${c}</v></c>`;
    if (typeof c === "string") return `<c r="${ref}" t="inlineStr"><is><t>${esc(c)}</t></is></c>`;
    if (typeof c.v === "boolean") return `<c r="${ref}" t="b"><f>${esc(c.f)}</f><v>${c.v ? 1 : 0}</v></c>`;
    return typeof c.v === "number" ? `<c r="${ref}"><f>${esc(c.f)}</f><v>${c.v}</v></c>` : `<c r="${ref}" t="str"><f>${esc(c.f)}</f><v>${esc(c.v)}</v></c>`;
  }).join("")}</row>`).join("")}</sheetData></worksheet>`;
}
const sheets = { Orders: rows, "Large orders": summary };
const names = Object.keys(sheets) as (keyof typeof sheets)[];
const files: Record<string, Uint8Array> = {
  "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`),
  "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
  "xl/workbook.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`),
  "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`),
};
names.forEach((n, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sheets[n])); });
writeFileSync(new URL("./google-orders.xlsx", import.meta.url), zipSync(files, { mtime: new Date("2026-01-01T00:00:00Z") }));
console.log("wrote fixtures/google-orders.xlsx", { orders: orders.length, large: big });
