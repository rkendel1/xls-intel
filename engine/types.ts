import type { Scalar } from "./calc.ts";
import type { MacroAnalysis, MacroButton } from "./macros.ts";

export type CellType = "n" | "s" | "b" | "e";
export type FormatKind = "general" | "date" | "percent" | "currency" | "number" | "text";

/** A defined name. `scope` is the one sheet it belongs to (absent: the whole workbook). */
export interface DefinedName {
  name: string;
  /** Its definition as the workbook stores it. Relative references read as they would from A1. */
  ref: string;
  scope?: string;
  hidden: boolean;
  /** Where it points, when it is one fixed cell or range. */
  sheet?: string;
  range?: string;
  kind?: "constant" | "range" | "formula" | "external" | "invalid";
  /** Why SI cannot use it: another workbook, cells that no longer exist, a name defined twice or through itself. */
  problem?: string;
}
export interface CellInv {
  ref: string;
  row: number;
  col: number;
  type: CellType;
  value: Scalar;
  formula?: string;
  /** The formula as the workbook holds it, when it was rewritten for evaluation (structured table references). */
  asWritten?: string;
  /** A Google Sheets export: "anchor" holds Google's own formula (unwrapped), "spill" a spilled result's value only. */
  google?: "anchor" | "spill";
  /** An array formula's anchor: the range its results fill (e.g. "Q3:Q56"). */
  array?: string;
  /** Entered as an array formula: its ranges are worked with as a whole, not one cell at a time. */
  whole?: true;
  format: FormatKind;
  numFmt?: string;
}
export interface ValidationInv { sqref: string; type: string; operator?: string; formula1?: string; formula2?: string; list?: string[]; /** The range a list's choices were read from, when they are not typed into the rule. */ listFrom?: string; allowBlank: boolean }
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
  /** Rows of the column that hold another formula than the dominant one. */
  otherFormulas?: { r1c1: string; example: string; refs: string[] }[];
  /** Cells holding a constant in a column whose other cells hold the dominant formula. */
  constantsInFormulaColumn: string[];
  /** Text that reads as a number in a mostly numeric column ("42", "7,001.50", "$1,200"). */
  numericText: string[];
  /** Text in a mostly date column, with the date it reads as when that is certain (null: invalid or ambiguous). */
  dateText: { ref: string; text: string; reads: string | null }[];
  /** One value typed in more than one way (case, surrounding spaces, a trailing full stop) in a column of categories. */
  spellings: { value: string; variants: { text: string; refs: string[] }[] }[];
  /** Cells of a type that differs from the column's dominant type. */
  typeOutliers: string[];
  format: FormatKind;
  validation?: ValidationInv;
  samples: Scalar[];
  min?: number;
  max?: number;
}
export interface RegionInv {
  /** The title of its own right above it, when the sheet has several tables ("To do", "January"). */
  title?: { ref: string; text: string };
  /** Values merged down over several rows that hold other entries of their own. */
  spans?: { col: number; range: string; value: Scalar }[];
  id: string;
  sheet: string;
  range: string;
  headerRow: number;
  firstDataRow: number;
  lastDataRow: number;
  rowCount: number;
  columns: ColumnProfile[];
  /** A trailing row whose formulas only aggregate their own column above it: a totals row, not a record. */
  totalsRow?: number;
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
  tables: { name: string; ref: string; columns: string[]; totalsRowCount?: number; /** Its heading row is switched off. */ headless?: true }[];
  regions: RegionInv[];
  /** Cells outside every region: a label to the left of a formula reads as a labelled output. */
  /** Rows people do not see: hidden by hand (or by grouping), left out by a filter, or one of the two, when the file
   *  does not say which. */
  hiddenRows?: { row: number; why: "hidden" | "filtered" | "unclear" }[];
  /** Columns people do not see, as numbers. */
  hiddenColumns?: number[];
  labelled: { label: string; labelRef: string; ref: string; formula?: string; value: Scalar }[];
  /** A form's fields: "Label:" rows outside every table, with the cell beside them (or the text after the colon in
   *  the same cell). Only filled when a sheet has at least two such rows. `signoff` marks signature/approval lines. */
  form?: FormFieldInv[];
  /** The form is filled in more than once down this sheet: the rows of each copy, the first being the model. */
  formCopies?: { firstRow: number; lastRow: number }[];
  blankRows: number[];
}
export interface FormFieldInv { label: string; labelRef: string; ref: string; value: Scalar; formula?: string; inline?: boolean; signoff?: boolean }
export interface FormulaInv {
  sheet: string;
  ref: string;
  formula: string;
  /** As written in the workbook, when `formula` is its rewrite (structured table references → ranges). */
  asWritten?: string;
  r1c1?: string;
  /** Everything it reads, directly or through the names it uses. */
  refs: { sheet: string; range: string }[];
  names: string[];
  /** Why it cannot be worked out: a name that cannot be resolved, or cells of another workbook. */
  unresolved?: string[];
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
    /** The macro project, read as text and analysed statically (never run); or why it could not be read. */
    macroProject?: { readable: true; analysis: MacroAnalysis } | { readable: false; reason: string; buttons: MacroButton[] };
    definedNames: DefinedName[];
    externalLinks: number;
    warnings: string[];
    /** docProps/core.xml modified time (ms), when present. */
    savedAt?: number;
    /** Set when the file shows it was written by Google Sheets (its export markers). */
    producer?: "google-sheets";
  };
  sheets: SheetInv[];
  /** Cells the charts read, and the sheet each chart is on. The charts themselves are not rebuilt. */
  charts?: { on: string; sheet: string; range: string }[];
  formulas: FormulaInv[];
  dependencies: { from: string; to: string; formulas: number }[];
  recompute: {
    checked: number;
    matched: number;
    mismatched: { sheet: string; ref: string; cached: Scalar; computed: Scalar }[];
    volatile: { sheet: string; ref: string }[];
    /** Volatile cells (TODAY/NOW) checked as of the workbook's last save, kept apart from the strict check. */
    asOfSave?: { savedAt: number; checked: number; matched: number; differ: { sheet: string; ref: string; cached: Scalar; computed: Scalar }[] };
    unsupported: { sheet: string; ref: string; fn: string }[];
    /**
     * Google Sheets formulas whose result spills over several cells: every spilled value Google exported, checked
     * against the computed array. `blocked` marks a cell in the spill area that holds something other than a spilled
     * result (Google cannot spill over it and shows #REF! at the formula).
     */
    spills?: { anchors: number; checked: number; matched: number; differ: { sheet: string; ref: string; anchor: string; cached: Scalar; computed: Scalar; blocked?: boolean }[]; blocked?: { sheet: string; anchor: string; cells: number }[] };
  };
}
