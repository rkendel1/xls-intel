/**
 * Spreadsheet Intelligence: turns an undocumented business process, encoded in a spreadsheet, into an understood,
 * approved, working and evolvable application.
 *
 *   upload → deterministic inspection → evidence-backed reconstruction (OBSERVED / INFERRED / PROPOSED + unknowns)
 *   → versioned process specification → explicit, version-specific approval → generation (FeltKit) → verification
 *   → deployment (AppBoundry) → evolution (change requests, new versions, forks)
 *
 * Where each piece lives:
 *   - Accounts, organizations, roles, invitations     auth (one organization = one tenant; every record below is tenant-scoped)
 *   - The source workbook (immutable bytes)           AppPort Services files, per organization
 *   - Inventory and reconstruction documents          `blobs`, content-addressed (sha256), never rewritten
 *   - Findings, evidence, questions                   their own collections, each citing source cells
 *   - Specifications, approvals                       `specs` (versioned by content digest), `approvals`
 *   - Generations, deployments, verification          `generations`, `deployments` (with runtime evidence)
 *   - History                                         app.auditTrail, in the same transaction as each change
 *
 * The deterministic engine is in engine/ (no FeltKit dependency); the factory that builds and deploys generated
 * applications is in factory/.
 */
import { feltkit, s } from "@feltdb/feltkit";

const env: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const MAIL = Boolean(env.MAILPORT_URL) || env.NODE_ENV !== "production";
const NOTIFY = ["notifications.read", "notifications.update"];
const WORK = ["files.*", "jobs.create", "jobs.execute", "configuration.read", ...NOTIFY];
/** Describing a change runs the environment's model; FeltKit records each generation on an agent task of the caller's. */
const DESCRIBE = ["feltkit.agent.write"];

export const app = feltkit({
  name: "spreadsheet-intelligence",
  description: "Upload a business spreadsheet; get an evidence-backed understanding of the process it encodes, an improved process to approve, and a working application you own.",
  roles: {
    person: [...NOTIFY],
    operator: ["configuration.*", "credential.*", "intelligence.*", "apikeys.*", "webhooks.*", "jobs.*", "schedules.*", "files.read", "notifications.read", "feltkit.operations.*"],
    // Organization roles. Approval and deployment are owner/admin decisions; members investigate and propose.
    owner: ["si.*", "tenant.*", ...WORK, ...DESCRIBE],
    admin: ["si.*", "tenant.members.manage", ...WORK, ...DESCRIBE],
    member: ["si.read", "si.write", ...WORK, ...DESCRIBE],
    viewer: ["si.read", "files.read", "configuration.read", ...NOTIFY],
  },
  auth: {
    accounts: { roles: ["person"], ...(MAIL ? { magicLink: true, email: { from: env.SI_MAIL_FROM ?? "hello@example.com" } } : {}) },
    providers: { github: { broker: true }, google: { broker: true } },
    tenant: { name: "organization", roles: ["owner", "admin", "member", "viewer"], create: "anyone", invitations: { ttlMs: 7 * 24 * 3_600_000 } },
  },
  dev: {
    users: [
      { id: "ada", name: "Ada Lovelace", roles: ["person", "operator"] },
      { id: "lin", name: "Lin Chen", roles: ["person"] },
    ],
  },
  services: {
    files: { maxBytes: 25 * 1024 * 1024 },
    configuration: true,
    intelligence: true,
    notifications: { types: ["analysis.ready", "spec.approved", "app.live", "app.failed"] },
    jobs: { handlers: { "workbook.inspect": "workbooks:inspect" } },
  },
});

export const actor = s.object({ id: s.string(), type: s.string(), name: s.optional(s.string()) });

export const PROJECT_STATUS = ["new", "analyzing", "rejected", "ready", "approved", "generating", "live", "failed"] as const;

/** A customer's project: one business process, from its workbook to its application. */
export const projects = app.collection(
  "projects",
  {
    name: s.string({ minLength: 1, maxLength: 120 }),
    status: s.enum(PROJECT_STATUS),
    statusDetail: s.optional(s.string({ maxLength: 2000 })),
    workbookId: s.optional(s.string()),
    analysisId: s.optional(s.string()),
    latestSpec: s.optional(s.integer()),
    approvedSpec: s.optional(s.integer()),
    liveDeploymentId: s.optional(s.string()),
    forkedFrom: s.optional(s.object({ projectId: s.string(), name: s.string(), specVersion: s.integer(), digest: s.string() })),
    createdBy: actor,
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { tenant: true, indexes: [{ fields: ["status"] }] },
);

/** The uploaded workbook: immutable source evidence. The bytes are in the files service; nothing ever rewrites them. */
export const workbooks = app.collection(
  "workbooks",
  {
    projectId: s.string(),
    fileId: s.string(),
    name: s.string({ maxLength: 260 }),
    size: s.integer(),
    sha256: s.string(),
    format: s.string(),
    status: s.enum(["received", "inspected", "rejected"]),
    rejection: s.optional(s.object({ code: s.string(), message: s.string() })),
    inventoryDigest: s.optional(s.string()),
    /** Where the bytes came from when SI fetched them itself (a Google Sheet's export), with when. */
    source: s.optional(s.object({ kind: s.enum(["google-sheets"]), spreadsheetId: s.string({ maxLength: 128 }), fetchedAt: s.number() })),
    uploadedBy: actor,
    uploadedAt: s.number(),
  },
  { tenant: true, indexes: [{ fields: ["projectId"] }] },
);

/** Large derived documents (inventory, reconstruction, specification), stored once by content digest, in parts. */
export const blobs = app.collection(
  "blobs",
  { projectId: s.string(), kind: s.string(), digest: s.string(), part: s.integer(), parts: s.integer(), data: s.string({ maxLength: 300_000 }) },
  { tenant: true, indexes: [{ fields: ["digest"] }, { fields: ["projectId"] }] },
);

/** One analysis of one workbook: the engine version, the documents it produced, and counts. */
export const analyses = app.collection(
  "analyses",
  {
    projectId: s.string(),
    workbookId: s.string(),
    engine: s.string(),
    inventoryDigest: s.string(),
    reconstructionDigest: s.string(),
    purpose: s.string({ maxLength: 2000 }),
    stats: s.object({ observed: s.integer(), inferred: s.integer(), proposed: s.integer(), unknowns: s.integer(), formulas: s.integer(), recomputed: s.integer(), matched: s.integer(), sheets: s.integer(), notComputed: s.optional(s.integer()), producer: s.optional(s.string()) }),
    createdAt: s.number(),
  },
  { tenant: true, indexes: [{ fields: ["projectId"] }] },
);

export const evidence = app.collection(
  "evidence",
  { projectId: s.string(), analysisId: s.string(), key: s.string(), kind: s.string(), sheet: s.optional(s.string()), range: s.optional(s.string()), detail: s.string({ maxLength: 4000 }), formula: s.optional(s.string({ maxLength: 4000 })), values: s.optional(s.unknown()) },
  { tenant: true, indexes: [{ fields: ["analysisId"] }, { fields: ["key"] }] },
);

/** A finding, classified: OBSERVED (the workbook states it), INFERRED (an interpretation), PROPOSED (a change). */
export const findings = app.collection(
  "findings",
  {
    projectId: s.string(),
    analysisId: s.string(),
    key: s.string(),
    classification: s.enum(["OBSERVED", "INFERRED", "PROPOSED"]),
    category: s.string(),
    title: s.string({ maxLength: 400 }),
    statement: s.string({ maxLength: 4000 }),
    evidence: s.array(s.string(), { maxItems: 50 }),
    confidence: s.optional(s.enum(["high", "medium", "low"])),
    basis: s.optional(s.string({ maxLength: 1000 })),
    source: s.string(),
    proposal: s.optional(s.object({
      key: s.string(), defaultAccepted: s.boolean(), changes: s.string(), preserves: s.string(),
      // The seven-point explanation of a business-preserving improvement; "material" proposals are never on by default.
      kind: s.optional(s.enum(["usability", "automation", "simplification", "material"])),
      today: s.optional(s.string()), proposed: s.optional(s.string()), eliminates: s.optional(s.string()), daily: s.optional(s.string()), assumptions: s.optional(s.string()),
    })),
    decision: s.optional(s.object({ accepted: s.boolean(), by: actor, at: s.number() })),
  },
  { tenant: true, indexes: [{ fields: ["analysisId"] }, { fields: ["projectId"] }] },
);

/** What the workbook cannot tell: asked only when it changes the application or its correctness. */
export const questions = app.collection(
  "questions",
  {
    projectId: s.string(),
    analysisId: s.string(),
    key: s.string(),
    question: s.string({ maxLength: 2000 }),
    why: s.string({ maxLength: 2000 }),
    impact: s.enum(["critical", "material", "minor"]),
    evidence: s.array(s.string(), { maxItems: 50 }),
    options: s.optional(s.array(s.string())),
    assumption: s.optional(s.string({ maxLength: 1000 })),
    affects: s.string(),
    answer: s.optional(s.object({ choice: s.optional(s.string({ maxLength: 500 })), text: s.optional(s.string({ maxLength: 2000 })), by: actor, at: s.number(),
      /** The decision this answer came from: what was asked, in whose words ("si" or "model:<provider>/<model>"), and the choice made. */
      via: s.optional(s.object({ decision: s.string(), asked: s.string({ maxLength: 2000 }), wordedBy: s.string(), chose: s.string({ maxLength: 500 }), effect: s.string(), note: s.optional(s.string({ maxLength: 1500 })) })) })),
  },
  { tenant: true, indexes: [{ fields: ["analysisId"] }, { fields: ["projectId"] }] },
);

/**
 * A model's rewording of the owner's decisions, as checked (assist/wording.ts): what may be shown, what was refused and
 * why, and which model at which endpoint wrote it. Only words: choices, consequences and answers are never in here.
 */
export const wordings = app.collection(
  "interview_wordings",
  {
    projectId: s.string(),
    analysisId: s.string(),
    status: s.enum(["worded", "failed"]),
    proposed: s.integer(),
    accepted: s.unknown(),
    rejected: s.unknown(),
    model: s.object({ provider: s.string(), model: s.string(), endpoint: s.optional(s.string()), protocol: s.optional(s.string()), generationId: s.optional(s.string()), inputDigest: s.optional(s.string()), durationMs: s.optional(s.number()), inputTokens: s.optional(s.number()), outputTokens: s.optional(s.number()) }),
    error: s.optional(s.string({ maxLength: 2000 })),
    createdBy: actor,
    createdAt: s.number(),
  },
  { tenant: true, indexes: [{ fields: ["projectId"] }, { fields: ["analysisId"] }] },
);

/** A version of the business-process specification. Immutable once written; identified by its content digest. */
export const specs = app.collection(
  "specs",
  {
    projectId: s.string(),
    version: s.integer(),
    digest: s.string(),
    blobDigest: s.string(),
    title: s.string(),
    status: s.enum(["draft", "approved", "superseded"]),
    blocking: s.array(s.string()),
    material: s.array(s.string()),
    changeRequests: s.unknown(),
    createdBy: actor,
    createdAt: s.number(),
  },
  { tenant: true, unique: [["projectId", "version"]], indexes: [{ fields: ["projectId"] }] },
);

/** An explicit, version-specific approval: who approved which exact specification, when, with which assumptions. */
export const approvals = app.collection(
  "approvals",
  {
    projectId: s.string(),
    specVersion: s.integer(),
    specDigest: s.string(),
    approvedBy: actor,
    approvedAt: s.number(),
    assumptions: s.array(s.object({ question: s.string(), resolution: s.string(), by: s.string() })),
    exceptions: s.array(s.string()),
    statement: s.string({ maxLength: 2000 }),
  },
  { tenant: true, unique: [["projectId", "specVersion"]], indexes: [{ fields: ["projectId"] }] },
);

/** A generation with no progress for this long was interrupted (its longest step is bounded at 10 minutes). */
export const STALE_GENERATION_MS = 30 * 60_000;
export const isStaleGeneration = (g: { status: string; requestedAt: number; updatedAt?: number }, now: number) =>
  !["live", "rejected", "failed"].includes(g.status) && now - (g.updatedAt ?? g.requestedAt) > STALE_GENERATION_MS;

export const GENERATION_STATUS = ["queued", "generating", "building", "testing", "deploying", "verifying", "live", "rejected", "failed"] as const;

/** One generation of an application from one approved specification, with the evidence of each step. */
export const generations = app.collection(
  "generations",
  {
    projectId: s.string(),
    approvalId: s.string(),
    specVersion: s.integer(),
    specDigest: s.string(),
    appName: s.string(),
    status: s.enum(GENERATION_STATUS),
    error: s.optional(s.string({ maxLength: 4000 })),
    sourceDigest: s.optional(s.string()),
    files: s.optional(s.array(s.object({ path: s.string(), sha256: s.string() }), { maxItems: 200 })),
    runtimeDigests: s.optional(s.object({ calc: s.string(), runtime: s.string() })),
    artifact: s.optional(s.object({ manifestSha256: s.string(), moduleSha256: s.string() })),
    tests: s.optional(s.object({ passed: s.integer(), failed: s.integer(), names: s.array(s.string()) })),
    steps: s.array(s.object({ step: s.string(), exitCode: s.integer(), ms: s.integer(), at: s.number(), command: s.string(), tail: s.string({ maxLength: 4000 }) }), { maxItems: 60 }),
    requestedBy: actor,
    requestedAt: s.number(),
    finishedAt: s.optional(s.number()),
    /** Last sign of life: a run that stops moving (the server restarted mid-run) is recognised as interrupted. */
    updatedAt: s.optional(s.number()),
  },
  { tenant: true, indexes: [{ fields: ["projectId"] }] },
);

/** A deployment of a generated application on AppBoundry, with the runtime's own evidence and the verification report. */
export const deployments = app.collection(
  "deployments",
  {
    projectId: s.string(),
    generationId: s.string(),
    appName: s.string(),
    specVersion: s.integer(),
    status: s.enum(["running", "stopped", "superseded", "rejected"]),
    url: s.string(),
    pid: s.integer(),
    host: s.string(),
    environment: s.string(),
    runtime: s.unknown(),
    migration: s.optional(s.array(s.object({ entity: s.string(), added: s.integer(), skipped: s.integer() }))),
    verification: s.unknown(),
    verified: s.boolean(),
    lastCheck: s.optional(s.object({ at: s.number(), alive: s.boolean(), answered: s.boolean(), detail: s.string() })),
    startedAt: s.number(),
    stoppedAt: s.optional(s.number()),
  },
  { tenant: true, indexes: [{ fields: ["projectId"] }] },
);

/** A requested change to an application, as explicit operations on its specification. */
export const changes = app.collection(
  "changes",
  { projectId: s.string(), ops: s.unknown(), note: s.string({ maxLength: 2000 }), specVersion: s.integer(), requestedBy: actor, requestedAt: s.number() },
  { tenant: true, indexes: [{ fields: ["projectId"] }] },
);

/**
 * A change described in plain words and interpreted by the environment's model: what it understood, its questions,
 * and the operations SI checked against the specification version it was based on. A proposal changes nothing; only
 * `changes:accept` turns its checked operations into a change request (a new draft version that needs approval).
 */
export const changeProposals = app.collection(
  "change_proposals",
  {
    projectId: s.string(),
    description: s.string({ maxLength: 4000 }),
    answers: s.array(s.object({ ask: s.string({ maxLength: 500 }), answer: s.string({ maxLength: 1000 }) }), { maxItems: 10 }),
    basedOn: s.object({ version: s.integer(), digest: s.string() }),
    status: s.enum(["proposed", "accepted", "rejected", "failed"]),
    interpretation: s.string({ maxLength: 1000 }),
    impact: s.array(s.string({ maxLength: 500 }), { maxItems: 20 }),
    questions: s.array(s.object({ ask: s.string({ maxLength: 500 }), options: s.optional(s.array(s.string({ maxLength: 500 }), { maxItems: 6 })), assumed: s.string({ maxLength: 500 }) }), { maxItems: 10 }),
    ops: s.unknown(),
    rejected: s.unknown(),
    changeSet: s.array(s.string({ maxLength: 1000 }), { maxItems: 50 }),
    touches: s.array(s.string(), { maxItems: 20 }),
    cannot: s.array(s.string({ maxLength: 500 }), { maxItems: 10 }),
    complete: s.boolean(),
    /** Which model interpreted it (provider/model) and FeltKit's generation record, never a credential. */
    model: s.object({ provider: s.string(), model: s.string(), generationId: s.optional(s.string()) }),
    error: s.optional(s.string({ maxLength: 2000 })),
    specVersion: s.optional(s.integer()),
    decidedBy: s.optional(actor),
    decidedAt: s.optional(s.number()),
    createdBy: actor,
    createdAt: s.number(),
  },
  { tenant: true, indexes: [{ fields: ["projectId"] }] },
);

/** Every project's history, written in the same transaction as each change. */
export const trail = app.auditTrail("project_history", { subjects: ["project"] as const, tenant: true });
