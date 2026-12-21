/** A1 references: columns, cells, ranges. 1-based rows and columns. */
export interface CellAddr { row: number; col: number }
export interface RangeAddr { start: CellAddr; end: CellAddr }

export function colToNum(col: string): number {
  let n = 0;
  for (const ch of col.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
export function numToCol(n: number): string {
  let s = "";
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
export function parseCell(ref: string): CellAddr {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(ref.trim());
  if (!m) throw new Error(`Not a cell reference: ${ref}`);
  return { col: colToNum(m[1]), row: Number(m[2]) };
}
export const cellRef = (a: CellAddr) => `${numToCol(a.col)}${a.row}`;
export function parseRange(ref: string): RangeAddr {
  const [a, b] = ref.split(":");
  const s = parseCell(a);
  const e = b ? parseCell(b) : s;
  return { start: { row: Math.min(s.row, e.row), col: Math.min(s.col, e.col) }, end: { row: Math.max(s.row, e.row), col: Math.max(s.col, e.col) } };
}
export const rangeRef = (r: RangeAddr) => (r.start.row === r.end.row && r.start.col === r.end.col ? cellRef(r.start) : `${cellRef(r.start)}:${cellRef(r.end)}`);
export const inRange = (a: CellAddr, r: RangeAddr) => a.row >= r.start.row && a.row <= r.end.row && a.col >= r.start.col && a.col <= r.end.col;
/** "A1:B2 D4" (a space-separated sqref) → ranges. */
export const parseSqref = (sqref: string) => sqref.trim().split(/\s+/).filter(Boolean).map(parseRange);
