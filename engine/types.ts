import type { Scalar } from "./calc.ts";

export type CellType = "n" | "s" | "b" | "e";
export type FormatKind = "general" | "date" | "percent" | "currency" | "number" | "text";

export interface CellInv {
  ref: string;
  row: number;
  col: number;
  type: CellType;
  value: Scalar;
  formula?: string;
  format: FormatKind;
  numFmt?: string;
}
export interface ValidationInv { sqref: string; type: string; operator?: string; formula1?: string; formula2?: string; list?: string[]; allowBlank: boolean }
export interface ConditionalInv { sqref: string; rules: { type: string; operator?: string; formulas: string[] }[] }
export interface ColumnProfile {
  col: number;
  letter: string;
  header: string;
  field: string;
  cells: { first: string; last: string };
  counts: { number: number; string: number; boolean: number; date: number; error: number; blank: number; formula: number };
  distinct: number;
  duplicates: { value: string; refs: string[] }[];
  dominantFormula?: { r1c1: string; example: string; exampleRef: string; count: number };
  /** Cells holding a constant in a column whose other cells hold the dominant formula. */
  constantsInFormulaColumn: string[];
  /** Text that reads as a number in a mostly numeric column. */
  numericText: string[];
  /** Cells of a type that differs from the column's dominant type. */
  typeOutliers: string[];
  format: FormatKind;
  validation?: ValidationInv;
  samples: Scalar[];
  min?: number;
  max?: number;
}
export interface RegionInv {
  id: string;
  sheet: string;
  range: string;
  headerRow: number;
  firstDataRow: number;
  lastDataRow: number;
  rowCount: number;
  columns: ColumnProfile[];
}
export interface SheetInv {
  name: string;
  index: number;
  state: "visible" | "hidden" | "veryHidden";
  dimension?: string;
  usedRange?: string;
  cellCount: number;
  formulaCount: number;
  cells: CellInv[];
  merged: string[];
  validations: ValidationInv[];
  conditionalFormats: ConditionalInv[];
  tables: { name: string; ref: string; columns: string[] }[];
  regions: RegionInv[];
  /** Cells outside every region: a label to the left of a formula reads as a labelled output. */
  labelled: { label: string; labelRef: string; ref: string; formula?: string; value: Scalar }[];
  blankRows: number[];
}
export interface FormulaInv {
  sheet: string;
  ref: string;
  formula: string;
  r1c1?: string;
  refs: { sheet: string; range: string }[];
  names: string[];
  functions: string[];
  unsupported: string[];
  volatile: boolean;
  constants: number[];
  cached: Scalar;
  parseError?: string;
}
export interface Inventory {
  version: 1;
  source: { name: string; format: "xlsx" | "csv"; sha256: string; bytes: number };
  workbook: {
    date1904: boolean;
    macros: boolean;
    definedNames: { name: string; ref: string; sheet?: string; range?: string; hidden: boolean; scope?: string }[];
    externalLinks: number;
    warnings: string[];
  };
  sheets: SheetInv[];
  formulas: FormulaInv[];
  dependencies: { from: string; to: string; formulas: number }[];
  recompute: {
    checked: number;
    matched: number;
    mismatched: { sheet: string; ref: string; cached: Scalar; computed: Scalar }[];
    volatile: { sheet: string; ref: string }[];
    unsupported: { sheet: string; ref: string; fn: string }[];
  };
}
