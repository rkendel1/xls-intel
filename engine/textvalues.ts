/** Reading values that a workbook holds as text: shared by inspection (to report them) and migration (to convert them). */

/** "7,001.50", "$1,200", " 42 " → a number; anything else → NaN. Thousands separators and a leading currency sign only. */
export function numberFromText(t: string): number {
  const x = t.trim().replace(/^[$€£]\s*/, "");
  if (!/^-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(x)) return NaN;
  return Number(x.replace(/,/g, ""));
}
/**
 * Date text read only when unambiguous: ISO (2026-03-09), or day/month/year where one part is over 12 (so the order
 * is certain). An invalid date (31/04, month 13) or an ambiguous one (03/04/2026) is not read.
 */
export function dateFromText(t: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t.trim());
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t.trim());
  let y: number, m: number, d: number;
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (dmy) {
    const a = Number(dmy[1]), b = Number(dmy[2]); y = Number(dmy[3]);
    if (a > 12 && b <= 12) [d, m] = [a, b];
    else if (b > 12 && a <= 12) [m, d] = [a, b];
    else return null;
  } else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
