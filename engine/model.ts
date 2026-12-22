/** The reconstruction's vocabulary: evidence, findings, unknowns, and the structured business model they support. */
import type { Scalar } from "./calc.ts";

export type Classification = "OBSERVED" | "INFERRED" | "PROPOSED";
export type Category =
  | "purpose" | "entity" | "field" | "identifier" | "relationship" | "calculation" | "rule" | "parameter" | "workflow"
  | "report" | "input" | "output" | "manual-step" | "exception" | "duplicate" | "anomaly" | "assumption" | "missing" | "improvement" | "structure" | "macro";

export interface Evidence {
  id: string;
  kind: "cell" | "range" | "formula" | "validation" | "conditional-format" | "named-range" | "column-profile" | "structure" | "recompute" | "macro";
  sheet?: string;
  range?: string;
  detail: string;
  values?: Scalar[];
  formula?: string;
}
export interface Finding {
  id: string;
  classification: Classification;
  category: Category;
  title: string;
  statement: string;
  evidence: string[];
  /** Inferences and proposals say how sure they are and why. */
  confidence?: "high" | "medium" | "low";
  basis?: string;
  /** "deterministic:<rule>" or "model:<provider>/<model>". */
  source: string;
  /** Proposals: accepted by default? The customer decides. */
  proposal?: Proposal;
}
/**
 * A proposed improvement, explained the same way every time: what happens today, what would happen instead, what work
 * it removes, which business rules it keeps, what changes day to day, what it assumes, and what the customer approves.
 * `kind` says how far it reaches: a usability improvement, automation of work people already do, a simplification of
 * the process, or a material change to how the business operates (never on by default).
 */
export interface Proposal {
  key: string;
  defaultAccepted: boolean;
  changes: string;
  preserves: string;
  kind?: "usability" | "automation" | "simplification" | "material";
  today?: string;
  proposed?: string;
  eliminates?: string;
  daily?: string;
  assumptions?: string;
}
export interface Unknown {
  id: string;
  question: string;
  why: string;
  impact: "critical" | "material" | "minor";
  evidence: string[];
  options?: string[];
  /** What the specification assumes until the customer answers; never applied to a critical unknown. */
  assumption?: string;
  /** Answers that do not resolve the question: choosing one keeps it unresolved (and, if critical, blocking). */
  holds?: string[];
  affects: string;
}

/** Spec expressions: calc.ts nodes plus field / param / lookup / agg / column. */
export type SpecExpr = { k: string; [key: string]: any };

/**
 * How a result is worked out, step by step, recorded while SI translates the formula, never written afterwards: what
 * the owner is told about a calculation is what the application calculates.
 */
export type TraceStep =
  /** A defined name: what it stands for, and the sheet it belongs to (none: the whole workbook). */
  | { kind: "name"; name: string; scope?: string; definition: string }
  /** A cell with its own formula, worked out in place. */
  | { kind: "cell"; sheet: string; ref: string; formula: string; saved: Scalar; /** On a sheet the workbook hides (as below). */ hidden?: true }
  /** A column of records. */
  | { kind: "records"; label: string; field: string; sheet: string; range: string; hidden?: true; /** Only the lines of this document ("statement"). */ of?: string }
  | { kind: "setting"; label: string; sheet: string; ref: string; saved: Scalar; hidden?: true }
  /** What a function means here, or what the workbook's version of it does that the application's does not. */
  | { kind: "meaning"; text: string };
export interface Trace { sheet: string; ref: string; formula: string; steps: TraceStep[]; saved: Scalar }

export interface FieldModel {
  name: string;
  label: string;
  type: "string" | "number" | "integer" | "currency" | "percent" | "date" | "boolean" | "enum";
  enum?: string[];
  required: boolean;
  identifier?: boolean;
  reference?: { entity: string; field: string };
  calc?: { expr: SpecExpr; formula: string; exampleRef: string; volatile: boolean; explain: string; trace?: Trace; /** Cells of the column that hold a different rule. */ except?: string[] };
  overrides?: string[];
  source: {
    sheet: string; column: string; header: string; range: string;
    /** Its column is hidden in the workbook. */
    hidden?: true;
    /** A form field: one fixed cell (or, `inline`, the text after the label's colon in that cell). */
    cell?: string; inline?: boolean;
    /** Values no cell holds: the document's reference (the workbook's name), the document a line belongs to, or a status
     *  read from whether its signature/approval lines are filled in. */
    fill?: "document" | "partOf" | "signoff";
    signoff?: { ref: string; state: string; label?: string }[];
  };
}
export interface EntityModel {
  name: string;
  /** Kept on a sheet the workbook hides: the application uses it and does not show it to everyone. */
  hidden?: true;
  collection: string;
  label: string;
  source: { sheet: string; range: string; headerRow: number; firstDataRow: number; lastDataRow: number };
  idField?: string;
  fields: FieldModel[];
  rowCount: number;
  /** A form: the sheet is one document (a timesheet, an invoice), filled in once per period or case, not a list. */
  form?: true;
  /** A form filled in more than once (one per sheet, or several down one sheet): each copy is one document with the
   *  same layout, `rowOffset` rows below the first. Lines carry their own rows per copy. Absent: one copy, `source`. */
  copies?: { sheet: string; rowOffset: number; reference: string; firstDataRow?: number; lastDataRow?: number }[];
  /** Lines of a form: each belongs to one document, named in `field`. */
  partOf?: { entity: string; field: string };
}
export interface ParameterModel { name: string; label: string; value: Scalar; source: { sheet: string; ref: string; definedName?: string; /** On a sheet the workbook hides. */ hidden?: true } }
export interface WorkflowModel {
  entity: string;
  field: string;
  states: string[];
  stamps: { field: string; state: string; consistent: boolean; exceptions: string[] }[];
}
export interface ReportModel {
  name: string;
  label: string;
  source: { sheet: string; range: string };
  rows: { label: string; metrics: { name: string; label: string; expr: SpecExpr; ref: string; cached: Scalar }[] }[];
  outputs: { label: string; expr: SpecExpr; ref: string; cached: Scalar; trace?: Trace; /** How the workbook shows it, when not as a plain number. */ type?: "date" | "currency" | "percent" }[];
}
export interface BusinessModel {
  purpose: string;
  entities: EntityModel[];
  parameters: ParameterModel[];
  workflows: WorkflowModel[];
  reports: ReportModel[];
  /** Set when the workbook does not show enough to build from: said plainly instead of forcing a classification. */
  insufficient?: string;
}
export interface Reconstruction {
  version: 1;
  inventory: { sha256: string; name: string };
  evidence: Evidence[];
  findings: Finding[];
  unknowns: Unknown[];
  model: BusinessModel;
  /** Records the migration will carry, read from the workbook: per entity, row number → field values. */
  stats: { observed: number; inferred: number; proposed: number; unknowns: number };
}
