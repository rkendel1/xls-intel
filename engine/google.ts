/**
 * Google Sheets exports. When Google writes an .xlsx, a cell whose function Excel lacks is written as
 *   IFERROR(__xludf.DUMMYFUNCTION("<the Google formula, quotes doubled>"), <the value Google showed>)
 * and every other cell of that formula's spilled result as
 *   IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""), <the value Google showed>)
 * which does not say which formula produced it. (Documented by third parties, not by Google: docs.grid.is "Google
 * Sheets Dummy Values"; spreadsheetweb.com "google-sheets-excel-dummyfunction"; the `formulas` library registers the
 * name. Which functions Google wraps is not predictable from their names.)
 *
 * Evaluated as written, such a cell always "recomputes" to its saved value through IFERROR's fallback, which would
 * prove nothing. So the wrapper is removed when the cell is read: an anchor keeps Google's own formula, a spilled cell
 * keeps only its value and is marked as a result, not as typed data.
 */
import { parseFormula } from "./formula.ts";

/** The default for a Google Sheets formula SI cannot compute; verification recognises it in the approved specification. */
export const GOOGLE_KEPT = "Its results are brought over as the values Google showed at export, and are not recalculated.";

export type GoogleCell = { kind: "anchor"; original: string } | { kind: "spill" };

export function googleExport(formula: string): GoogleCell | null {
  if (!/__xludf\.DUMMYFUNCTION/i.test(formula)) return null;
  let e;
  try { e = parseFormula(formula); } catch { return null; }
  if (e.k !== "fn" || e.name !== "IFERROR" || e.args.length !== 2) return null;
  const d = e.args[0];
  if (d.k !== "fn" || d.name !== "__XLUDF.DUMMYFUNCTION" || d.args.length !== 1 || d.args[0].k !== "str") return null;
  const original = d.args[0].v.trim();
  if (original === "\"COMPUTED_VALUE\"") return { kind: "spill" };
  return original ? { kind: "anchor", original: original.replace(/^=/, "") } : null;
}

/**
 * A Google Sheets share link: "https://docs.google.com/spreadsheets/d/<id>/edit?usp=sharing" (any path after the ID).
 * Only the ID is taken from it; the address SI fetches is built from the ID alone, so a link can never point SI at
 * another host or path.
 */
export function parseSheetLink(link: string): { id: string } | { error: string } {
  let u: URL;
  try { u = new URL(link.trim()); } catch { return { error: "That is not a link. Copy it from the sheet's Share button, or from the address bar." }; }
  if (u.protocol !== "https:" || u.hostname !== "docs.google.com") return { error: "That is not a Google Sheets link (it should start with https://docs.google.com/spreadsheets/)." };
  if (/^\/spreadsheets\/d\/e\//.test(u.pathname)) return { error: "That is a \"Publish to the web\" link. Use the sheet's own link instead: Share → Copy link." };
  const m = /^\/spreadsheets\/d\/([A-Za-z0-9_-]{20,128})(?:\/|$)/.exec(u.pathname);
  if (!m) return { error: "That Google link is not a spreadsheet. Open the sheet and copy its link." };
  return { id: m[1] };
}

export const exportPath = (id: string) => `/spreadsheets/d/${id}/export?format=xlsx`;

/** The file name Google gives the export (its Content-Disposition), made safe; otherwise one built from the ID. */
export function exportName(disposition: string | null, id: string): string {
  let name = "";
  const star = disposition && /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition);
  const plain = disposition && /filename\s*=\s*"([^"]+)"/i.exec(disposition);
  try { name = star ? decodeURIComponent(star[1].trim()) : plain ? plain[1] : ""; } catch { name = plain ? plain[1] : ""; }
  name = name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!name) name = `Google Sheet ${id.slice(0, 8)}`;
  return /\.xlsx$/i.test(name) ? name : `${name.replace(/\.[A-Za-z0-9]{1,5}$/, "")}.xlsx`;
}
