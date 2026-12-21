/**
 * SaaSKit: one product, three audiences. Your team builds it and collaborates around it; the public sees what you
 * publish; your customers get a place of their own. One product model underneath, different permissions on top.
 *
 * Where each piece lives:
 *   - Organization, team members, roles, invitations    auth.tenant (one organization = one workspace)
 *   - The product, its features and roadmap,
 *     discussions, reactions, decisions                 this file's collections, per organization
 *   - Who is looking at a feature right now             app.presence (leases that end on their own)
 *   - History and the activity feed                     app.auditTrail (one history; the feed is a query over it)
 *   - Notifications                                     AppPort Services notifications, sent only when a change commits
 *   - The public page                                    `pages` (the team's draft and what was published) and `sites`,
 *                                                        the public projection: written only by the team's publishing
 *                                                        functions, in the same transaction, and rebuilt from them
 *
 * Everything is stored in this application's FeltDB instance (.feltkit/<environment>/state). `npx feltkit inspect`
 * shows it.
 */
import { feltkit, s } from "@feltdb/feltkit";

/**
 * The server's environment. An AppBoundry artifact has none (no `process`), and does not serve accounts either: there,
 * people sign in through the host. Read it only where it exists, so this module loads on both.
 */
const env: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

/** Account e-mail (sign-in links and codes, invitations) where it can be delivered: development's local inbox, or a transport. */
const MAIL = Boolean(env.MAILPORT_URL) || env.NODE_ENV !== "production";

const NOTIFY = ["notifications.read", "notifications.update", "notifications.send"];

export const app = feltkit({
  name: "spreadsheet-intelligence",
  description: "Build your product, bring your team together, and give your customers a place to belong.",
  roles: {
    // Every account: their own notifications, and (as a customer of a product) its customer portal. What a person may
    // do inside an organization comes from their role there.
    person: ["notifications.read", "notifications.update"],
    // The application's operators (not an organization role): configuration, credentials, models and services for the
    // whole environment, in Studio. In development, Ada; in production, `npx feltkit operator grant`.
    operator: ["configuration.*", "credential.*", "intelligence.*", "apikeys.*", "webhooks.*", "jobs.*", "schedules.*", "files.read", "notifications.read", "feltkit.operations.*"],
    // Organization roles (auth.tenant.roles), highest first.
    owner: ["product.*", "tenant.*", "feltkit.workers.write", "feltkit.agent.read", "feltkit.agent.write", "configuration.read", "files.*", ...NOTIFY],
    admin: ["product.*", "tenant.members.manage", "feltkit.workers.write", "feltkit.agent.read", "feltkit.agent.write", "configuration.read", "files.*", ...NOTIFY],
    member: ["product.read", "product.write", "product.discuss", "product.propose", "feltkit.agent.read", "feltkit.agent.write", "configuration.read", "files.*", ...NOTIFY],
    viewer: ["product.read", "product.discuss", "feltkit.agent.read", "configuration.read", "files.read", ...NOTIFY],
    // The product agent's role in an organization: it reads, comments, and proposes features (each proposal waits for
    // a person's approval). It acts only under the work grant of the person working with it, so never beyond them.
    agent: ["product.read", "product.discuss", "product.propose", "configuration.read", "feltkit.agent.write"],
  },
  auth: {
    // E-mail and password, a one-time link or code by e-mail, or GitHub/Google through FeltKit's sign-in broker.
    // In production the e-mail options appear once a mail transport is set (MAILPORT_URL, SAASKIT_MAIL_FROM).
    accounts: { roles: ["person"], ...(MAIL ? { magicLink: true, email: { from: env.SAASKIT_MAIL_FROM ?? "hello@example.com" } } : {}) },
    providers: { github: { broker: true }, google: { broker: true } },
    tenant: { name: "organization", roles: ["owner", "admin", "member", "viewer", "agent"], create: "anyone", invitations: { ttlMs: 7 * 24 * 3_600_000 } },
  },
  // The product agent (agent/): FeltKit builds and runs it. It is optional: the application works without it, and
  // without a model key it can run a scripted model (SAASKIT_AGENT_MODEL=deterministic). It reaches the product only
  // through the capabilities in feltkit/assistant.ts, with its role in the organization intersected with the work grant
  // of the person working with it. An AppBoundry artifact does not run it.
  eve: {
    assistant: {
      displayName: "Product agent",
      roles: ["agent"],
      tenantRole: "agent",
      capabilities: ["product.*"],
      // The agent gets only an allowlisted environment, so what agent/agent.ts reads is delegated by name.
      env: ["SAASKIT_AGENT_MODEL", "SAASKIT_AGENT_STEP_MS", "AI_GATEWAY_API_KEY"],
    },
  },
  dev: {
    users: [
      { id: "ada", name: "Ada Lovelace", roles: ["person", "operator"] },
      { id: "lin", name: "Lin Chen", roles: ["person"] },
      // A customer: an ordinary account with no organization role.
      { id: "cam", name: "Cam Rivera", roles: ["person"] },
    ],
  },
  services: {
    files: { maxBytes: 5 * 1024 * 1024 },
    // Variables an operator changes in Studio → Services → Configuration, live, with no redeploy.
    configuration: true,
    // The model FeltKit's model calls use, chosen in Studio → Models, per environment, with no redeploy.
    intelligence: true,
    notifications: { types: ["feature.assigned", "feature.status", "feature.comment", "feature.decision", "feedback.new", "feedback.status", "release.shipped"] },
    // Durable background work (AppPort Services jobs): retried, run once per job, as the person who started it.
    jobs: { handlers: { "release.announce": "customers:announce" } },
  },
});

const actor = s.object({ id: s.string(), type: s.string(), name: s.optional(s.string()) });

/** The organization's product: one per organization. */
export const products = app.collection(
  "products",
  {
    name: s.string({ minLength: 1, maxLength: 80 }),
    tagline: s.string({ maxLength: 160 }),
    description: s.string({ maxLength: 4000 }),
    createdBy: actor,
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { tenant: true },
);

export const FEATURE_STATUS = ["idea", "planned", "building", "released"] as const;

/** A feature of the product: an idea until the team plans it, builds it and releases it. */
export const features = app.collection(
  "features",
  {
    title: s.string({ minLength: 1, maxLength: 140 }),
    description: s.string({ maxLength: 8000 }),
    status: s.enum(FEATURE_STATUS),
    owner: s.optional(s.string()),
    createdBy: actor,
    createdAt: s.number(),
    updatedAt: s.number(),
    updatedBy: actor,
    /** Bumped on every change: an edit names the revision it started from, and a stale one is refused (no silent overwrite). */
    revision: s.integer(),
    /** Shown on the public roadmap (title, description, stage only; never its discussion). */
    public: s.optional(s.boolean()),
  },
  { tenant: true, search: ["title", "description"], indexes: [{ fields: ["status"] }, { fields: ["owner"] }] },
);

/** A comment on a feature. Team-only in v1; never edited by anyone but its author. */
export const comments = app.collection(
  "comments",
  {
    featureId: s.string(),
    body: s.string({ minLength: 1, maxLength: 4000 }),
    author: actor,
    createdAt: s.number(),
    editedAt: s.optional(s.number()),
  },
  { tenant: true, indexes: [{ fields: ["featureId"] }] },
);

export const REACTIONS = ["👍", "🎉", "❤️", "👀", "🚀"] as const;

/** One person's reaction to a feature or a comment; at most one of each kind per person per subject. */
export const reactions = app.collection(
  "reactions",
  {
    subject: s.string(),
    emoji: s.enum(REACTIONS),
    by: s.string(),
    at: s.number(),
  },
  { tenant: true, unique: [["subject", "emoji", "by"]], indexes: [{ fields: ["subject"] }] },
);

/** What the team decided about a feature, and why. A decision is never edited; a later one supersedes it. */
export const decisions = app.collection(
  "decisions",
  {
    featureId: s.string(),
    decision: s.string({ minLength: 1, maxLength: 2000 }),
    rationale: s.string({ maxLength: 4000 }),
    decidedBy: actor,
    decidedAt: s.number(),
    supersedes: s.optional(s.string()),
  },
  { tenant: true, indexes: [{ fields: ["featureId"] }] },
);

/** Who has a feature open right now: a lease each, renewed while the page is open, ending on its own when it closes. */
export const viewing = app.presence("viewing", { featureId: s.string(), name: s.string() }, { ttlMs: 30_000, tenant: true, indexes: [{ fields: ["featureId"] }] });

/** The product's history, recorded in the same transaction as each change. The activity feed reads it. */
export const trail = app.auditTrail("product", { subjects: ["product"] as const, tenant: true });

const pageContent = {
  headline: s.string({ maxLength: 120 }),
  subheadline: s.string({ maxLength: 300 }),
  about: s.string({ maxLength: 6000 }),
  ctaLabel: s.string({ maxLength: 40 }),
  ctaUrl: s.string({ maxLength: 500 }),
  accent: s.string({ maxLength: 7 }),
  showRoadmap: s.boolean(),
  showChangelog: s.boolean(),
};

/**
 * The organization's public page: the draft the team edits (saved as they type) and the content as last published.
 * The draft is never public; publishing copies it.
 */
export const pages = app.collection(
  "pages",
  {
    ...pageContent,
    slug: s.string({ minLength: 1, maxLength: 40 }),
    updatedAt: s.number(),
    updatedBy: actor,
    published: s.optional(s.object(pageContent)),
    publishedAt: s.optional(s.number()),
    publishedBy: s.optional(actor),
    live: s.boolean(),
  },
  { tenant: true },
);

/** A release: what shipped, when, and the features it shipped. The public changelog lists them. */
export const releases = app.collection(
  "releases",
  {
    title: s.string({ minLength: 1, maxLength: 140 }),
    notes: s.string({ maxLength: 6000 }),
    featureIds: s.array(s.string(), { maxItems: 50 }),
    releasedAt: s.number(),
    releasedBy: actor,
  },
  { tenant: true, indexes: [{ fields: ["releasedAt"] }] },
);

const publicFeature = s.object({ id: s.string(), title: s.string(), description: s.string(), status: s.string() });

/**
 * The public projection of each live page, by slug: what signed-out visitors read. It holds nothing of its own:
 * the team's publishing functions rewrite it in the same transaction as the change it reflects, from the records
 * above, and it is removed when the page is taken down.
 */
export const sites = app.collection(
  "sites",
  {
    tenantId: s.string(),
    slug: s.string(),
    product: s.object({ name: s.string(), tagline: s.string() }),
    page: s.object(pageContent),
    roadmap: s.array(publicFeature, { maxItems: 500 }),
    changelog: s.array(s.object({ id: s.string(), title: s.string(), notes: s.string(), releasedAt: s.number(), features: s.array(s.string()) }), { maxItems: 200 }),
    publishedAt: s.number(),
    updatedAt: s.number(),
  },
  { unique: [["slug"], ["tenantId"]] },
);

// ---- Customers -----------------------------------------------------------------------------------------------
// Customers are ordinary accounts that joined a product through its public page. They hold no role in the
// organization, so their records are not tenant-scoped: every one names the organization (`tenantId`) it belongs
// to, and customers:* functions (feltkit/customers.ts) enforce the boundary in one place, both ways.

export const ACCESS = ["free", "pro"] as const;

/** An account that is a customer of an organization's product, and its access level (set by the team). */
export const customers = app.collection(
  "customers",
  { tenantId: s.string(), accountId: s.string(), name: s.string(), email: s.optional(s.string()), access: s.enum(ACCESS), joinedAt: s.number() },
  { unique: [["tenantId", "accountId"]], indexes: [{ fields: ["accountId"] }, { fields: ["tenantId"] }] },
);

export const FEEDBACK_STATUS = ["new", "reviewed", "planned", "declined", "shipped"] as const;

/** A request or idea from a customer, triaged by the team and linked to a feature. */
export const feedback = app.collection(
  "feedback",
  {
    tenantId: s.string(),
    accountId: s.string(),
    customerName: s.string(),
    title: s.string({ minLength: 1, maxLength: 140 }),
    body: s.string({ maxLength: 4000 }),
    status: s.enum(FEEDBACK_STATUS),
    featureId: s.optional(s.string()),
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { indexes: [{ fields: ["tenantId"] }, { fields: ["accountId"] }, { fields: ["featureId"] }] },
);

/** A customer following a public feature: they hear when it ships. */
export const follows = app.collection(
  "follows",
  { tenantId: s.string(), featureId: s.string(), accountId: s.string(), at: s.number() },
  { unique: [["tenantId", "featureId", "accountId"]], indexes: [{ fields: ["accountId"] }, { fields: ["featureId"] }] },
);

/**
 * Telling customers about a release: a durable job, separate from the release itself (which is already public when
 * this starts). Its state, attempts and outcome are kept here, for the team to see and retry.
 */
export const announcements = app.collection(
  "announcements",
  {
    releaseId: s.string(),
    state: s.enum(["queued", "sent", "failed"]),
    recipients: s.integer(),
    attempts: s.array(s.object({ at: s.number(), outcome: s.string(), detail: s.optional(s.string()) }), { maxItems: 50 }),
    queuedAt: s.number(),
    sentAt: s.optional(s.number()),
  },
  { tenant: true, unique: [["releaseId"]] },
);

/** A file attached to a feature (mockups, specs, screenshots). The bytes are in FeltKit's files service, per organization. */
export const attachments = app.collection(
  "attachments",
  { featureId: s.string(), fileId: s.string(), name: s.string(), contentType: s.string(), size: s.integer(), addedBy: actor, addedAt: s.number() },
  { tenant: true, unique: [["fileId"]], indexes: [{ fields: ["featureId"] }] },
);
