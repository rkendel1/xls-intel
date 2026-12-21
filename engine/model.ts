/** The reconstruction's vocabulary: evidence, findings, unknowns, and the structured business model they support. */
import type { Scalar } from "./calc.ts";

export type Classification = "OBSERVED" | "INFERRED" | "PROPOSED";
export type Category =
  | "purpose" | "entity" | "field" | "identifier" | "relationship" | "calculation" | "rule" | "parameter" | "workflow"
  | "report" | "input" | "output" | "manual-step" | "exception" | "duplicate" | "anomaly" | "assumption" | "missing" | "improvement" | "structure";

export interface Evidence {
  id: string;
  kind: "cell" | "range" | "formula" | "validation" | "conditional-format" | "named-range" | "column-profile" | "structure" | "recompute";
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
  proposal?: { key: string; defaultAccepted: boolean; changes: string; preserves: string };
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
  affects: string;
}

/** Spec expressions: calc.ts nodes plus field / param / lookup / agg / column. */
export type SpecExpr = { k: string; [key: string]: any };

export interface FieldModel {
  name: string;
  label: string;
  type: "string" | "number" | "integer" | "currency" | "percent" | "date" | "boolean" | "enum";
  enum?: string[];
  required: boolean;
  identifier?: boolean;
  reference?: { entity: string; field: string };
  calc?: { expr: SpecExpr; formula: string; exampleRef: string; volatile: boolean; explain: string };
  overrides?: string[];
  source: { sheet: string; column: string; header: string; range: string };
}
export interface EntityModel {
  name: string;
  collection: string;
  label: string;
  source: { sheet: string; range: string; headerRow: number; firstDataRow: number; lastDataRow: number };
  idField?: string;
  fields: FieldModel[];
  rowCount: number;
}
export interface ParameterModel { name: string; label: string; value: Scalar; source: { sheet: string; ref: string; definedName?: string } }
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
  outputs: { label: string; expr: SpecExpr; ref: string; cached: Scalar }[];
}
export interface BusinessModel {
  purpose: string;
  entities: EntityModel[];
  parameters: ParameterModel[];
  workflows: WorkflowModel[];
  reports: ReportModel[];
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
