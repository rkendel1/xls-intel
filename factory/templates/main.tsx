/**
 * The application's screens. Everything shown is driven by the approved process specification (feltkit/_spec.ts):
 * its record types, fields, relationships, statuses, calculations, reports and settings. Nothing here is specific to
 * one spreadsheet, so a change to the specification changes the screens with it.
 *
 * Home answers three questions: what is happening, what needs attention, what to do next. Each record type has a
 * list (search, status filters), a detail view (its values, what is worked out for you, related records, history)
 * and forms that follow the rules. Owners also see settings and can set a calculated value by hand, with a reason.
 */
import { StrictMode, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { browserTokenStore, createClient, ref } from "@feltdb/feltkit/client";
import { SPEC } from "../feltkit/_spec";
import { actions, lockedReason, toCsv, type RuleWorkflow } from "../feltkit/_rules";
import "./styles.css";

/** The access key this browser holds, if it was given one. */
const keys = browserTokenStore("app-session");
// One-click sign-in from Spreadsheet Intelligence: #session=<token> is stored once and removed from the address bar
// (a URL fragment never reaches the server).
{
  const hit = /[#&]session=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (hit) { keys.set(hit[1]); history.replaceState(null, "", location.pathname + location.search); }
}
const withKey = () => createClient({ session: "bearer", tokens: keys });
const withCookie = () => createClient({ session: "cookie" });
// With an access key, every request carries the key and no cookies. Without one, the browser's own sign-in is used:
// where the application is hosted, whoever opened it is already signed in.
let client = keys.get() ? withKey() : withCookie();
/** Who is signed in. A key that is no longer accepted gives way to the browser's own sign-in; one that could not be checked is kept. */
async function whoIsHere(): Promise<any> {
  if (!keys.get()) { if (client.mode !== "cookie") client = withCookie(); return client.session(); }
  const s: any = await client.session().catch(() => undefined);
  if (s?.principal) return s;
  const browser = withCookie(), b: any = await browser.session();
  if (s?.principal !== null && !b.principal && !b.accounts?.providers?.length) return b;
  keys.set(null); client = browser;
  return b;
}
/** Back from a provider's page: takes what it left in the address, and says what went wrong if it did. */
const returned: Promise<string> = client.handleRedirect().then((r) => (r?.kind === "error" ? r.message : ""), () => "");
const q = (n: string, a: any = {}) => client.query(ref<"query">(n), a) as Promise<any>;
const m = (n: string, a: any = {}) => client.mutation(ref<"mutation">(n), a) as Promise<any>;

// ---- The specification, typed for the screens --------------------------------------------------------------------
type Field = { name: string; label: string; type: string; hidden?: boolean; required?: boolean; enum?: string[]; enforceEnum?: boolean; reference?: { entity: string; field: string; enforce: boolean }; calc?: { explain: string; steps?: string[]; formula: string; volatile: boolean }; overridable?: boolean; identifier?: boolean };
type Entity = { name: string; collection: string; label: string; hidden?: boolean; idField?: string; uniqueId?: boolean; fields: Field[]; partOf?: { entity: string; field: string } };
type Workflow = RuleWorkflow;
const ENTITIES = SPEC.entities as unknown as Entity[];
/** Tables the spreadsheet kept on hidden sheets: used by the calculations, and listed for the owner under Settings. */
const SHOWN = ENTITIES.filter((e) => !e.hidden);
const WORKFLOWS = SPEC.workflows as unknown as Workflow[];
const REPORTS = SPEC.reports as unknown as { name: string; label: string }[];
const PARAMS = SPEC.parameters as unknown as { name: string; label: string; value: unknown }[];
const entityOf = (name: string) => ENTITIES.find((e) => e.name === name)!;
const workflowOf = (e: Entity) => WORKFLOWS.find((w) => w.entity === e.name);
const NUMERIC = new Set(["number", "integer", "currency", "percent"]);
/** The specification's role words → this application's permissions (as the backend maps them). */
const PERM: Record<string, string> = { read: "data.read", write: "data.write", settings: "settings.write", override: "override.write", setAnyStatus: "status.any", import: "import.run", approve: "workflow.approve" };
/** Lines of each kind that belong to a document, from the loaded records (for "complete before submitting"). */
function linesOf(ctx: { data: Record<string, any[]> }, e: Entity, r: any): { counts: Record<string, number>; labels: Record<string, string> } {
  const counts: Record<string, number> = {}, labels: Record<string, string> = {};
  for (const l of ENTITIES.filter((x) => x.partOf?.entity === e.name)) { counts[l.name] = (ctx.data[l.name] ?? []).filter((x) => e.idField && String(x[l.partOf!.field]) === String(r[e.idField])).length; labels[l.name] = one(l).toLowerCase(); }
  return { counts, labels };
}
/** Why a record can't be changed now: its own status is locked, or its document's is. */
function lockOf(ctx: { data: Record<string, any[]> }, e: Entity, r: any): string | null {
  const own = lockedReason(workflowOf(e), r);
  if (own || !e.partOf) return own;
  const doc = entityOf(e.partOf.entity);
  const parent = (ctx.data[doc.name] ?? []).find((x) => doc.idField && String(x[doc.idField]) === String(r[e.partOf!.field]));
  const why = lockedReason(workflowOf(doc), parent);
  return why ? `Its ${one(doc).toLowerCase()} ${why.charAt(0).toLowerCase()}${why.slice(1)}` : null;
}
function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const stamped = (e: Entity) => new Set((workflowOf(e)?.stamps ?? []).map((s) => s.field));

/** The record type people work in most: the one with statuses, else the one that refers to others, else the first. */
const PRIMARY = SHOWN.find((e) => workflowOf(e)) ?? SHOWN.find((e) => e.fields.some((f) => f.reference)) ?? SHOWN[0] ?? ENTITIES[0];

// ---- Words and numbers ---------------------------------------------------------------------------------------------
/** "CustomerID" → "Customer ID", "unit_price" → "Unit price": the spreadsheet's own words, made readable. */
function human(s: string): string {
  const words = s.replace(/[_]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Za-z])(\d)/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(/\s+/).filter(Boolean);
  return words.map((w, i) => (i > 0 && /^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : i === 0 ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");
}
const one = (e: Entity) => human(e.name);
const many = (e: Entity) => human(e.label);
const group = (n: number, decimals: number) => {
  const fixed = Math.abs(n).toFixed(decimals);
  const [int, frac] = fixed.split(".");
  return `${n < 0 ? "−" : ""}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const isErr = (v: any) => v !== null && typeof v === "object" && "err" in v;
function show(v: any, f?: Pick<Field, "type">): string {
  if (v === null || v === undefined || v === "") return "";
  if (isErr(v)) return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") {
    if (f?.type === "currency") return group(v, 2);
    // A calculated date arrives as the day number formulas count in; a time of day is its fraction.
    if (f?.type === "date" && v >= 0 && v < 2958466) return show(new Date(Math.floor(v) * 86_400_000 - 2_209_161_600_000).toISOString().slice(0, 10), f);
    if (f?.type === "percent") return `${group(v * 100, Number.isInteger(Math.round(v * 10000) / 100) ? 0 : 2)}%`;
    if (Number.isInteger(v)) return group(v, 0);
    return group(v, Math.abs(v) < 1 ? 4 : 2).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  }
  const s = String(v);
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (d && (f?.type === "date" || !f)) return `${Number(d[3])} ${MONTHS[Number(d[2]) - 1]} ${d[1]}`;
  return s;
}
const titleOf = (e: Entity, r: any) => (e.idField && r[e.idField] !== undefined && r[e.idField] !== "" ? String(r[e.idField]) : show(r[e.fields.find((f) => !f.calc && f.type === "string")?.name ?? ""]) || one(e));
/** A second line for a record: its first descriptive text field that is not the identifier. */
const subtitleOf = (e: Entity, r: any) => { const f = e.fields.find((x) => !x.calc && x.type === "string" && x.name !== e.idField && !x.reference && !x.enum); return f ? show(r[f.name]) : ""; };
function ago(at: number) {
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = new Date(at);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
function plain(e: any): string {
  const msg = String(e?.message ?? e);
  if (e?.code === "FORBIDDEN") return "You don't have permission to do that. Ask an owner.";
  if (e?.code === "CONFLICT" && /changed this record/.test(msg)) return "Someone else changed this while you were editing. Your view has been refreshed; make your change again.";
  if (e?.code === "UNAUTHENTICATED" || e?.code === "UNAUTHORIZED") return "Your sign-in has ended. Sign in again.";
  return msg.replace(/\.$/, "") + ".";
}

// ---- Routing (the address bar is the state, so links and Back work) -----------------------------------------------
type Route = { page: "home" } | { page: "list"; entity: Entity; filter?: string } | { page: "new"; entity: Entity; prefill?: Record<string, string>; back?: string } | { page: "edit"; entity: Entity; id: string } | { page: "record"; entity: Entity; id: string } | { page: "reports" } | { page: "settings" };
function parse(): Route {
  const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const [a, b, c, d] = path.split("/").map(decodeURIComponent);
  const params = new URLSearchParams(query);
  const filter = params.get("f") ?? undefined;
  const e = a === "r" ? ENTITIES.find((x) => x.name === b) : undefined;
  // A new line of a record: "#/r/line/new?set=parentField:value&back=#/r/parent/id" opens the form already filled in.
  if (e && c === "new") {
    const set = params.get("set");
    const at = set ? set.indexOf(":") : -1;
    const field = at > 0 ? e.fields.find((x) => x.name === set!.slice(0, at)) : undefined;
    const back = params.get("back");
    return { page: "new", entity: e, ...(field ? { prefill: { [field.name]: set!.slice(at + 1) } } : {}), ...(back?.startsWith("#/") ? { back } : {}) };
  }
  if (e && c && d === "edit") return { page: "edit", entity: e, id: c };
  if (e && c) return { page: "record", entity: e, id: c };
  if (e) return { page: "list", entity: e, filter };
  if (a === "reports" && REPORTS.length) return { page: "reports" };
  if (a === "settings") return { page: "settings" };
  return { page: "home" };
}
const href = { home: "#/", list: (e: Entity, f?: string) => `#/r/${e.name}${f ? `?f=${encodeURIComponent(f)}` : ""}`, record: (e: Entity, id: string) => `#/r/${e.name}/${id}`, create: (e: Entity, set?: { field: string; value: unknown }, back?: string) => `#/r/${e.name}/new${set || back ? `?${new URLSearchParams({ ...(set ? { set: `${set.field}:${String(set.value)}` } : {}), ...(back ? { back } : {}) })}` : ""}`, edit: (e: Entity, id: string) => `#/r/${e.name}/${id}/edit` };
const go = (h: string) => { location.hash = h.slice(1); scrollTo({ top: 0 }); };

// ---- What needs attention: worked out from the specification and the records, never from one spreadsheet's words ---
type Attention = { key: string; entity: Entity; text: string; count: number; filter: string; tone: "warn" | "info" };
const FLAG_NEGATIVE = new Set(["", "NO", "N", "FALSE", "OK", "0", "-"]);
/** A calculated text or yes/no field whose values are a small set (like OVERDUE / blank): its uncommon values flag records. */
function indicatorValues(e: Entity, f: Field, rows: any[]): string[] {
  if (!f.calc || NUMERIC.has(f.type) || f.type === "date" || rows.length < 2) return [];
  const counts = new Map<string, number>();
  for (const r of rows) { const v = isErr(r[f.name]) ? "" : show(r[f.name]); counts.set(v, (counts.get(v) ?? 0) + 1); }
  if (counts.size > 3 || counts.size < 2) return [];
  const mode = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  if (!FLAG_NEGATIVE.has(mode.toUpperCase())) return [];
  return [...counts.keys()].filter((v) => v !== mode && !FLAG_NEGATIVE.has(v.toUpperCase()));
}
/** "Overdue" and "OVERDUE": the value only repeats the field's name, so "marked OVERDUE" says it once. */
const sameWord = (label: string, v: string) => human(label).toLowerCase().replace(/[^a-z0-9]/g, "") === v.toLowerCase().replace(/[^a-z0-9]/g, "");
function matches(e: Entity, r: any, filter: string): boolean {
  const [kind, a, b] = filter.split(":");
  if (kind === "flagged") return (r.flags ?? []).length > 0;
  if (kind === "override") return e.fields.some((f) => f.overridable && r[`${f.name}Override`] !== undefined);
  if (kind === "status") return (r[workflowOf(e)?.field ?? ""] ?? "") === (a ?? "");
  if (kind === "calc") return show(r[a]) === b;
  if (kind === "missing") return r[a] === undefined || r[a] === null || r[a] === "";
  if (kind === "ref") return String(r[a] ?? "") === b;
  return true;
}
function describeFilter(e: Entity, filter: string): string {
  const [kind, a, b] = filter.split(":");
  if (kind === "flagged") return "carried over from your spreadsheet with something to check";
  if (kind === "override") return "with a value set by hand";
  if (kind === "status") return a ? `at ${a}` : "with no status";
  if (kind === "calc") { const l = e.fields.find((f) => f.name === a)?.label ?? a; return sameWord(l, b) ? `marked ${b}` : `where ${human(l).toLowerCase()} is ${b}`; }
  if (kind === "missing") return `with no ${human(e.fields.find((f) => f.name === a)?.label ?? a).toLowerCase()}`;
  if (kind === "ref") return `for ${b}`;
  return "";
}
function attention(data: Record<string, any[]>): Attention[] {
  const out: Attention[] = [];
  for (const e of ENTITIES) {
    const rows = data[e.name] ?? [];
    const label = many(e).toLowerCase();
    for (const f of e.fields) for (const v of indicatorValues(e, f, rows)) {
      const n = rows.filter((r) => show(r[f.name]) === v).length;
      out.push({ key: `${e.name}:calc:${f.name}:${v}`, entity: e, count: n, filter: `calc:${f.name}:${v}`, tone: "warn", text: `${n === 1 ? one(e) : many(e)} ${sameWord(f.label, v) ? `marked ${v}` : `where ${human(f.label).toLowerCase()} is ${v}`}` });
    }
    const wf = workflowOf(e);
    if (wf) { const n = rows.filter((r) => !r[wf.field]).length; if (n) out.push({ key: `${e.name}:nostatus`, entity: e, count: n, filter: "status:", tone: "warn", text: `${n === 1 ? one(e) : many(e)} with no ${human(wf.field).toLowerCase()}` }); }
    for (const f of e.fields.filter((x) => x.required && !x.calc && x.name !== wf?.field)) {
      const n = rows.filter((r) => r[f.name] === undefined || r[f.name] === null || r[f.name] === "").length;
      if (n) out.push({ key: `${e.name}:missing:${f.name}`, entity: e, count: n, filter: `missing:${f.name}`, tone: "warn", text: `${n === 1 ? one(e) : many(e)} missing ${human(f.label).toLowerCase()}` });
    }
    const flagged = rows.filter((r) => (r.flags ?? []).length).length;
    if (flagged) out.push({ key: `${e.name}:flagged`, entity: e, count: flagged, filter: "flagged", tone: "warn", text: `${flagged === 1 ? one(e) : many(e)} from your spreadsheet to double-check` });
    const over = rows.filter((r) => matches(e, r, "override")).length;
    if (over) out.push({ key: `${e.name}:override`, entity: e, count: over, filter: "override", tone: "info", text: `${over === 1 ? one(e) : many(e)} with a value set by hand` });
    void label;
  }
  return out;
}

// ---- Small pieces ---------------------------------------------------------------------------------------------------
function Badge({ children, tone = "" }: { children: ReactNode; tone?: string }) { return <span className={`badge ${tone}`}>{children}</span>; }
function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><strong>{title}</strong>{children ? <p>{children}</p> : null}{action}</div>;
}
function Value({ r, f }: { r: any; f: Field }) {
  const v = r[f.name];
  if (isErr(v)) return <span className="muted" title={`The rule could not be worked out here (${v.err})`}>—</span>;
  if (f.reference) {
    const target = entityOf(f.reference.entity);
    return v === undefined || v === "" ? null : <a href={`#/r/${target.name}/~${encodeURIComponent(String(v))}`}>{show(v, f)}</a>;
  }
  const wf = WORKFLOWS.find((w) => w.field === f.name && ENTITIES.some((e) => e.name === w.entity && e.fields.includes(f)));
  if (wf) return v ? <Badge tone="status">{String(v)}</Badge> : <span className="muted">—</span>;
  const hand = f.overridable && r[`${f.name}Override`] !== undefined;
  return <span className={hand ? "by-hand" : ""} title={hand ? `Set by hand: ${r[`${f.name}OverrideReason`] ?? ""}` : undefined}>{show(v, f)}{hand ? " ✎" : ""}</span>;
}
function useToast() {
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4500); return () => clearTimeout(t); }, [toast]);
  return { toast, ok: (text: string) => setToast({ text, tone: "ok" }), fail: (e: unknown) => setToast({ text: plain(e), tone: "error" }), clear: () => setToast(null) };
}
type Ctx = { data: Record<string, any[]>; reload: () => Promise<void>; can: (p: string) => boolean; toast: ReturnType<typeof useToast> };

// ---- Home ------------------------------------------------------------------------------------------------------------
function Home({ ctx, about }: { ctx: Ctx; about: any }) {
  const [reports, setReports] = useState<any[] | null>(null);
  useEffect(() => { Promise.all(REPORTS.map((r) => q("reports:run", { name: r.name }))).then(setReports, () => setReports([])); }, [ctx.data]);
  const items = attention(ctx.data);
  const needs = items.filter((i) => i.tone === "warn");
  const info = items.filter((i) => i.tone === "info");
  const tiles = (reports ?? []).flatMap((r) => r.outputs.map((o: any) => ({ ...o, report: r.label }))).filter((o: any) => !isErr(o.value) && o.value !== "" && o.value !== null).slice(0, 6);
  return (
    <div className="stack">
      <header className="hero">
        <h1>{about?.title ?? "Home"}</h1>
        {about?.purpose ? <p className="lead">{about.purpose}</p> : null}
        {ctx.can("data.write") ? <div className="row"><a className="btn primary" href={href.create(PRIMARY)}>New {one(PRIMARY).toLowerCase()}</a><a className="btn" href={href.list(PRIMARY)}>All {many(PRIMARY).toLowerCase()}</a></div> : null}
      </header>

      <section className="panel">
        <h2>Needs your attention</h2>
        {needs.length ? (
          <ul className="attention">{needs.map((i) => <li key={i.key}><a href={href.list(i.entity, i.filter)}><span className="count warn">{i.count}</span><span>{i.text}</span><span className="go">Review →</span></a></li>)}</ul>
        ) : <p className="ok-line">✓ Nothing needs your attention right now.</p>}
        {info.length ? <p className="small muted">{info.map((i, k) => <span key={i.key}>{k ? " · " : ""}<a href={href.list(i.entity, i.filter)}>{i.count} {i.text}</a></span>)}</p> : null}
      </section>

      {WORKFLOWS.map((wf) => {
        const e = entityOf(wf.entity);
        const rows = ctx.data[e.name] ?? [];
        return (
          <section className="panel" key={wf.entity}>
            <h2>{many(e)} by {human(wf.field).toLowerCase()}</h2>
            <div className="pipeline">{wf.states.map((st) => {
              const n = rows.filter((r) => r[wf.field] === st).length;
              return <a key={st} href={href.list(e, `status:${st}`)} className={n ? "" : "zero"}><strong>{n}</strong><span>{st}</span></a>;
            })}</div>
          </section>
        );
      })}

      {tiles.length ? (
        <section className="panel">
          <h2>At a glance</h2>
          <div className="tiles">{tiles.map((t: any) => <div className="tile" key={t.report + t.label}><strong>{show(t.value, t.type ? t : undefined)}</strong><span>{human(t.label)}</span></div>)}</div>
          <a className="small" href="#/reports">See the full {REPORTS.length === 1 ? "report" : "reports"} →</a>
        </section>
      ) : null}

      <section className="panel">
        <h2>Your records</h2>
        <div className="tiles">{SHOWN.map((e) => <a className="tile link" key={e.name} href={href.list(e)}><strong>{(ctx.data[e.name] ?? []).length}</strong><span>{many(e)}</span></a>)}</div>
      </section>
    </div>
  );
}

// ---- Lists ------------------------------------------------------------------------------------------------------------
/** The columns a list shows by default: identifier, status, references, then the rest; at most six. */
function defaultColumns(e: Entity): Field[] {
  const wf = workflowOf(e);
  const order = e.fields.filter((f) => !f.hidden).sort((a, b) => rank(a) - rank(b));
  function rank(f: Field) { return f.name === e.idField ? 0 : f.name === wf?.field ? 1 : f.reference ? 2 : f.required && !f.calc ? 3 : !f.calc ? 4 : 5; }
  const picked = order.slice(0, 5);
  const lastCalc = [...e.fields].reverse().find((f) => f.calc && !f.hidden && NUMERIC.has(f.type));
  if (lastCalc && !picked.includes(lastCalc)) picked.push(lastCalc);
  return e.fields.filter((f) => picked.includes(f));
}
function List({ ctx, e, filter }: { ctx: Ctx; e: Entity; filter?: string }) {
  const [search, setSearch] = useState("");
  const [all, setAll] = useState(false);
  const wf = workflowOf(e);
  const rows = ctx.data[e.name] ?? [];
  const cols = all ? e.fields.filter((f) => !f.hidden) : defaultColumns(e);
  const shown = rows.filter((r) => !filter || matches(e, r, filter)).filter((r) => !search || e.fields.some((f) => !f.hidden && show(r[f.name], f).toLowerCase().includes(search.toLowerCase())));
  return (
    <div className="stack">
      <header className="page-head">
        <div><h1>{many(e)}</h1><p className="muted">{rows.length} {rows.length === 1 ? one(e).toLowerCase() : many(e).toLowerCase()}{filter ? `, ${shown.length} ${describeFilter(e, filter)}` : ""}</p></div>
        {ctx.can("data.write") ? <a className="btn primary" href={href.create(e)}>New {one(e).toLowerCase()}</a> : null}
      </header>
      <div className="toolbar">
        <input className="search" type="search" placeholder={`Search ${many(e).toLowerCase()}`} value={search} onChange={(x) => setSearch(x.target.value)} aria-label={`Search ${many(e)}`} />
        {wf ? <div className="chips">
          <a className={!filter ? "chip on" : "chip"} href={href.list(e)}>All</a>
          {wf.states.map((st) => <a key={st} className={filter === `status:${st}` ? "chip on" : "chip"} href={href.list(e, `status:${st}`)}>{st} <span>{rows.filter((r) => r[wf.field] === st).length}</span></a>)}
        </div> : null}
        {filter && !filter.startsWith("status:") ? <a className="chip on" href={href.list(e)}>Showing {describeFilter(e, filter)} ✕</a> : null}
        {shown.length ? <button className="btn small" onClick={() => download(`${e.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`, toCsv(e, shown))}>Export CSV</button> : null}
      </div>
      {!rows.length ? (
        <Empty title={`No ${many(e).toLowerCase()} yet`} action={ctx.can("data.write") ? <a className="btn primary" href={href.create(e)}>Add the first one</a> : undefined} />
      ) : !shown.length ? (
        <Empty title="Nothing matches">Try a different search or filter.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr>{cols.map((f, i) => <th key={f.name} className={`${NUMERIC.has(f.type) ? "num" : ""} ${i > 2 ? "wide-only" : ""}`} title={f.calc ? `Worked out: ${f.calc.explain}` : undefined}>{human(f.label)}</th>)}</tr></thead>
            <tbody>{shown.map((r) => (
              <tr key={r.id} onClick={() => go(href.record(e, r.id))} tabIndex={0} onKeyDown={(k) => k.key === "Enter" && go(href.record(e, r.id))}>
                {cols.map((f, i) => <td key={f.name} className={`${NUMERIC.has(f.type) ? "num" : ""} ${i > 2 ? "wide-only" : ""}`}>{i === 0 && (r.flags ?? []).length ? <span className="dot" title="Something to double-check" /> : null}<Value r={r} f={f} /></td>)}
              </tr>))}</tbody>
          </table>
        </div>
      )}
      {e.fields.filter((f) => !f.hidden).length > cols.length || all ? <button className="link-btn" onClick={() => setAll(!all)}>{all ? "Show fewer columns" : `Show all ${e.fields.filter((f) => !f.hidden).length} columns`}</button> : null}
    </div>
  );
}

// ---- One record -------------------------------------------------------------------------------------------------------
function findRecord(ctx: Ctx, e: Entity, id: string) {
  const rows = ctx.data[e.name] ?? [];
  if (id.startsWith("~")) { const key = decodeURIComponent(id.slice(1)); return rows.find((r) => String(r[e.idField ?? ""]) === key); }
  return rows.find((r) => r.id === id);
}
function Record({ ctx, e, id }: { ctx: Ctx; e: Entity; id: string }) {
  const r = findRecord(ctx, e, id);
  const [busy, setBusy] = useState(false);
  const [hist, setHist] = useState<any[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [hand, setHand] = useState({ value: "", reason: "" });
  if (!r) return <Empty title={`This ${one(e).toLowerCase()} isn't here`} action={<a className="btn" href={href.list(e)}>Back to {many(e).toLowerCase()}</a>}>It may have been removed, or the link points to a record that does not exist.</Empty>;
  const wf = workflowOf(e);
  const st = wf ? r[wf.field] : undefined;
  const can = (w: string) => ctx.can(PERM[w] ?? w);
  const { counts, labels } = linesOf(ctx, e, r);
  const offered = wf ? actions(wf, e as any, r, can, counts, labels) : [];
  const lock = lockOf(ctx, e, r);
  const waiting = offered.length && !offered.some((a) => a.allowed) ? offered.find((a) => a.step.kind === "forward") ?? offered[0] : undefined;
  const inputs = e.fields.filter((f) => !f.calc && !f.hidden);
  const calcs = e.fields.filter((f) => f.calc && !f.hidden);
  const concealed = e.fields.filter((f) => f.hidden);
  const act = async (f: () => Promise<unknown>, done: string) => { setBusy(true); try { await f(); await ctx.reload(); ctx.toast.ok(done); setHist(null); } catch (x) { ctx.toast.fail(x); await ctx.reload(); } finally { setBusy(false); } };
  const related = SHOWN.flatMap((o) => o.fields.filter((f) => f.reference?.entity === e.name).map((f) => ({ o, f, rows: (ctx.data[o.name] ?? []).filter((x) => r[f.reference!.field] !== undefined && String(x[f.name]) === String(r[f.reference!.field])) })));
  return (
    <div className="stack">
      <a className="back" href={href.list(e)}>← {many(e)}</a>
      <header className="page-head">
        <div><div className="eyebrow">{one(e)}</div><h1>{titleOf(e, r)} {st ? <Badge tone="status">{st}</Badge> : null}</h1>{subtitleOf(e, r) ? <p className="muted">{subtitleOf(e, r)}</p> : null}</div>
        <div className="row">
          {ctx.can("data.write") ? offered.filter((a) => a.allowed).map((a) => <button key={a.step.to + a.step.kind} data-step={a.step.label} className={a.step.kind === "return" ? "btn" : "btn primary"} disabled={busy} onClick={() => act(() => m(`${e.collection}:advance`, { id: r.id, to: a.step.to }), a.step.kind === "return" ? `${titleOf(e, r)} returned for correction` : `${titleOf(e, r)} is now ${a.step.to}`)}>{a.step.label}</button>) : null}
          {ctx.can("data.write") && !lock ? <a className="btn" href={href.edit(e, r.id)}>Edit</a> : null}
        </div>
      </header>

      {(r.flags ?? []).length ? <div className="callout warn"><strong>To double-check — carried over from your spreadsheet:</strong><ul>{r.flags.map((t: string) => <li key={t}>{t}</li>)}</ul></div> : null}
      {waiting && ctx.can("data.write") ? <div className="callout" data-waiting>{waiting.step.may && !can(waiting.step.may) ? <>Waiting for someone who may {waiting.step.may} it: <strong>{waiting.step.label}</strong>.</> : <><strong>{waiting.step.label}</strong> — {waiting.why}</>}</div> : null}
      {lock ? <div className="callout" data-locked>{lock}</div> : null}
      {wf && !st ? <div className="callout warn">This {one(e).toLowerCase()} has no {human(wf.field).toLowerCase()}. {ctx.can("data.write") ? <>Choose one below.</> : null}</div> : null}

      <div className="grid-2">
        <section className="panel">
          <h2>Details</h2>
          <dl className="facts">{inputs.map((f) => <div key={f.name}><dt>{human(f.label)}</dt><dd><Value r={r} f={f} /></dd></div>)}</dl>
          {concealed.length ? <details className="more"><summary>From columns hidden in your spreadsheet</summary><dl className="facts">{concealed.map((f) => <div key={f.name}><dt>{human(f.label)}</dt><dd><Value r={r} f={f} />{f.calc ? <How explain={f.calc.explain} steps={f.calc.steps} /> : null}</dd></div>)}</dl></details> : null}
        </section>
        {calcs.length ? (
          <section className="panel">
            <h2>Worked out for you</h2>
            <dl className="facts">{calcs.map((f) => (
              <div key={f.name}>
                <dt>{human(f.label)}</dt>
                <dd><Value r={r} f={f} />{f.overridable && r[`${f.name}Override`] !== undefined ? <div className="explain">Set by hand: {r[`${f.name}OverrideReason`] || "no reason given"}</div> : <How explain={f.calc!.explain} steps={f.calc!.steps} />}
                  {f.overridable && ctx.can("override.write") ? (editing === f.name ? (
                    <form className="inline" onSubmit={(x) => { x.preventDefault(); const v = Number(hand.value); if (!hand.value || Number.isNaN(v)) return ctx.toast.fail(new Error("Enter a number")); if (!hand.reason.trim()) return ctx.toast.fail(new Error("Say why it is set by hand")); void act(() => m(`${e.collection}:override`, { id: r.id, field: f.name, value: v, reason: hand.reason.trim() }), `${human(f.label)} set by hand`).then(() => setEditing(null)); }}>
                      <input inputMode="decimal" placeholder="Value" value={hand.value} onChange={(x) => setHand({ ...hand, value: x.target.value })} aria-label="Value" />
                      <input placeholder="Why?" value={hand.reason} onChange={(x) => setHand({ ...hand, reason: x.target.value })} aria-label="Reason" />
                      <button className="btn small primary" disabled={busy}>Save</button><button type="button" className="btn small" onClick={() => setEditing(null)}>Cancel</button>
                    </form>
                  ) : (
                    <div className="row small-gap">
                      <button className="link-btn" onClick={() => { setEditing(f.name); setHand({ value: "", reason: "" }); }}>Set by hand</button>
                      {r[`${f.name}Override`] !== undefined ? <button className="link-btn" disabled={busy} onClick={() => act(() => m(`${e.collection}:override`, { id: r.id, field: f.name, value: null, reason: "" }), `${human(f.label)} follows its rule again`)}>Use the rule again</button> : null}
                    </div>
                  )) : null}
                </dd>
              </div>
            ))}</dl>
          </section>
        ) : null}
      </div>

      {wf && ctx.can("status.any") ? (
        <section className="panel row">
          <label className="small muted" htmlFor="setst">Set {human(wf.field).toLowerCase()} directly</label>
          <select id="setst" value={st ?? ""} disabled={busy} onChange={(x) => x.target.value && act(() => m(`${e.collection}:advance`, { id: r.id, to: x.target.value }), `${titleOf(e, r)} set to ${x.target.value}`)}>
            <option value="">—</option>{wf.states.map((s) => <option key={s}>{s}</option>)}
          </select>
        </section>
      ) : null}

      {related.filter((x) => x.rows.length || (ctx.can("data.write") && r[x.f.reference!.field] !== undefined)).map(({ o, f, rows }) => {
        const add = ctx.can("data.write") && !(lock && o.partOf?.entity === e.name) && r[f.reference!.field] !== undefined ? href.create(o, { field: f.name, value: r[f.reference!.field] }, href.record(e, r.id)) : null;
        const cols = defaultColumns(o).filter((c) => c.name !== f.name).slice(0, 5);
        return (
          <section className="panel" key={o.name + f.name}>
            <div className="spread"><h2>{many(o)} for this {one(e).toLowerCase()}</h2>
              <div className="row">{rows.length > 8 ? <a className="small" href={href.list(o, `ref:${f.name}:${r[f.reference!.field]}`)}>All {rows.length} →</a> : null}{add ? <a className="btn small" href={add}>Add {one(o).toLowerCase()}</a> : null}</div></div>
            {rows.length ? (
              <div className="table-wrap"><table>
                <thead><tr>{cols.map((c, i) => <th key={c.name} className={`${NUMERIC.has(c.type) ? "num" : ""} ${i > 2 ? "wide-only" : ""}`}>{human(c.label)}</th>)}</tr></thead>
                <tbody>{rows.slice(0, rows.length > 8 ? 8 : rows.length).map((x) => (
                  <tr key={x.id} onClick={() => go(href.record(o, x.id))}>{cols.map((c, i) => <td key={c.name} className={`${NUMERIC.has(c.type) ? "num" : ""} ${i > 2 ? "wide-only" : ""}`}><Value r={x} f={c} /></td>)}</tr>
                ))}</tbody>
              </table></div>
            ) : <p className="muted">No {many(o).toLowerCase()} yet.{add ? <> <a href={add}>Add the first one</a>.</> : null}</p>}
          </section>
        );
      })}

      <details className="more" onToggle={(x) => (x.target as HTMLDetailsElement).open && !hist && q("activity:of", { entity: e.name, id: r.id }).then((h) => setHist(h.events ?? h), () => setHist([]))}>
        <summary>History</summary>
        {hist === null ? <p className="muted">Loading…</p> : !hist.length ? <p className="muted">No changes recorded.</p> : (
          <ol className="history">{[...hist].reverse().map((h: any) => <li key={h.seq}><strong>{describeEvent(e, h)}</strong> <span className="muted">· {h.actor} · {ago(h.at)}</span></li>)}</ol>
        )}
      </details>

      {ctx.can("data.remove") && !lock ? <div><button className="link-btn danger" disabled={busy} onClick={() => confirm(`Delete ${titleOf(e, r)}? This cannot be undone.`) && act(() => m(`${e.collection}:remove`, { id: r.id }), `${titleOf(e, r)} deleted`).then(() => go(href.list(e)))}>Delete this {one(e).toLowerCase()}</button></div> : null}
    </div>
  );
}
function describeEvent(e: Entity, h: any): string {
  const d = h.data ?? {};
  const label = (n: string) => human(e.fields.find((f) => f.name === n)?.label ?? n);
  if (h.type === "created") return "Created";
  if (h.type === "imported") return "Brought over from the spreadsheet";
  if (h.type === "status") return `${d.from ? `${d.from} → ` : ""}${d.to}`;
  if (h.type === "override") return d.value === null ? `${label(d.field)} follows its rule again` : `${label(d.field)} set by hand to ${show(d.value)}${d.reason ? ` (${d.reason})` : ""}`;
  if (h.type === "updated") { const k = Object.keys(d); return k.length ? `Changed ${k.map(label).join(", ")}` : "Saved"; }
  if (h.type === "removed") return "Deleted";
  return human(h.type);
}

// ---- Forms --------------------------------------------------------------------------------------------------------------
function Form({ ctx, e, id, prefill, back }: { ctx: Ctx; e: Entity; id?: string; prefill?: Record<string, string>; back?: string }) {
  const existing = id ? findRecord(ctx, e, id) : undefined;
  const wf = workflowOf(e);
  const skip = stamped(e);
  const fields = e.fields.filter((f) => !f.calc && !skip.has(f.name) && f.name !== wf?.field);
  const [draft, setDraft] = useState<Record<string, any>>(() => Object.fromEntries(fields.map((f) => [f.name, existing?.[f.name] ?? prefill?.[f.name] ?? ""])));
  const [missing, setMissing] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (id && !existing) return <Empty title={`This ${one(e).toLowerCase()} isn't here`} action={<a className="btn" href={href.list(e)}>Back</a>} />;
  const toValue = (f: Field, v: any) => (v === "" || v === undefined ? undefined : NUMERIC.has(f.type) ? Number(v) : f.type === "boolean" ? Boolean(v) : v);
  const submit = async () => {
    const lacking = fields.filter((f) => f.required && (draft[f.name] === "" || draft[f.name] === undefined)).map((f) => f.name);
    setMissing(lacking);
    if (lacking.length) { setError(`Fill in ${lacking.map((n) => human(fields.find((f) => f.name === n)!.label)).join(", ")}.`); return; }
    const bad = fields.find((f) => NUMERIC.has(f.type) && draft[f.name] !== "" && Number.isNaN(Number(draft[f.name])));
    if (bad) { setError(`${human(bad.label)} must be a number.`); return; }
    const values = Object.fromEntries(fields.map((f) => [f.name, toValue(f, draft[f.name])]).filter(([, v]) => v !== undefined || existing));
    setBusy(true); setError("");
    try {
      if (existing) { await m(`${e.collection}:update`, { id: existing.id, revision: existing.revision, values }); await ctx.reload(); ctx.toast.ok("Saved"); go(href.record(e, existing.id)); }
      else { const newId = await m(`${e.collection}:create`, { values }); await ctx.reload(); ctx.toast.ok(`${one(e)} added`); go(back ?? href.record(e, newId)); }
    } catch (x) { setError(plain(x)); if ((x as any)?.code === "CONFLICT") await ctx.reload(); } finally { setBusy(false); }
  };
  return (
    <form className="stack narrow-form" onSubmit={(x) => { x.preventDefault(); void submit(); }}>
      <a className="back" href={existing ? href.record(e, existing.id) : back ?? href.list(e)}>← {existing ? titleOf(e, existing) : back ? "Back" : many(e)}</a>
      <h1>{existing ? `Edit ${titleOf(e, existing)}` : `New ${one(e).toLowerCase()}`}</h1>
      {!existing && wf ? <p className="muted">It starts at <Badge tone="status">{wf.states[0]}</Badge>.</p> : null}
      {error ? <div className="callout error" role="alert">{error}</div> : null}
      <div className="panel form-grid">
        {fields.map((f) => {
          const target = f.reference ? entityOf(f.reference.entity) : null;
          const options = target ? (ctx.data[target.name] ?? []).map((x) => ({ value: x[f.reference!.field], label: `${show(x[f.reference!.field])}${subtitleOf(target, x) ? ` — ${subtitleOf(target, x)}` : ""}` })).filter((o) => o.value !== undefined && o.value !== "") : null;
          const set = (v: any) => setDraft({ ...draft, [f.name]: v });
          const idf = `f-${f.name}`;
          return (
            <div key={f.name} className={`field ${missing.includes(f.name) ? "invalid" : ""}`}>
              <label htmlFor={idf}>{human(f.label)}{f.required ? <span className="req" aria-label="required"> *</span> : null}</label>
              {f.enum ? <select id={idf} value={draft[f.name] ?? ""} onChange={(x) => set(x.target.value)}><option value="">Choose…</option>{f.enum.map((o) => <option key={o}>{o}</option>)}{draft[f.name] && !f.enum.includes(draft[f.name]) ? <option>{draft[f.name]}</option> : null}</select>
                : options && f.reference?.enforce ? <select id={idf} value={draft[f.name] ?? ""} onChange={(x) => set(x.target.value)}><option value="">Choose…</option>{options.map((o) => <option key={String(o.value)} value={o.value}>{o.label}</option>)}</select>
                : f.type === "boolean" ? <input id={idf} type="checkbox" checked={Boolean(draft[f.name])} onChange={(x) => set(x.target.checked)} />
                : <input id={idf} list={options ? `${idf}-list` : undefined} type={f.type === "date" ? "date" : "text"} inputMode={NUMERIC.has(f.type) ? "decimal" : undefined} value={draft[f.name] ?? ""} onChange={(x) => set(x.target.value)} />}
              {options && !f.reference?.enforce ? <datalist id={`${idf}-list`}>{options.map((o) => <option key={String(o.value)} value={o.value}>{o.label}</option>)}</datalist> : null}
              {f.type === "percent" ? <span className="hint">As a fraction, e.g. 0.05 for 5%</span> : null}
            </div>
          );
        })}
      </div>
      <div className="row"><button className="btn primary" disabled={busy}>{busy ? "Saving…" : existing ? "Save changes" : `Add ${one(e).toLowerCase()}`}</button><a className="btn" href={existing ? href.record(e, existing.id) : back ?? href.list(e)}>Cancel</a></div>
    </form>
  );
}

// ---- Reports and settings -----------------------------------------------------------------------------------------------
/** A report column of amounts reads as amounts: when any value has cents, every value shows two decimals. */
function showColumn(all: any[], v: any): string {
  const nums = all.filter((x) => typeof x === "number");
  const cents = nums.some((x) => !Number.isInteger(x) && Math.abs(x) >= 1 && Math.abs(x * 100 - Math.round(x * 100)) < 1e-6);
  return cents && typeof v === "number" ? group(v, 2) : show(v);
}
/** How a result is worked out, from what Spreadsheet Intelligence recorded when it translated the formula. */
function How({ explain, steps }: { explain: string; steps?: string[] }) {
  return <details className="how"><summary>How is this worked out?</summary><div className="explain">{explain}{steps?.length ? <ul className="steps">{steps.map((x) => <li key={x}>{x}</li>)}</ul> : null}</div></details>;
}
function Reports({ ctx }: { ctx: Ctx }) {
  const [out, setOut] = useState<any[] | null>(null);
  useEffect(() => { Promise.all(REPORTS.map((r) => q("reports:run", { name: r.name }))).then(setOut, (x) => { ctx.toast.fail(x); setOut([]); }); }, [ctx.data]);
  if (!out) return <p className="muted">Working it out…</p>;
  return (
    <div className="stack">
      <header className="page-head"><div><h1>{REPORTS.length === 1 ? human(REPORTS[0].label) : "Reports"}</h1><p className="muted">Always up to date: worked out from your current records with your spreadsheet's own rules.</p></div></header>
      {out.map((r) => (
        <section key={r.name} className="panel">
          {REPORTS.length > 1 ? <h2>{human(r.label)}</h2> : null}
          {r.outputs.length ? <div className="tiles">{r.outputs.map((o: any) => <div className="tile" key={o.label}><strong>{show(o.value, o.type ? o : undefined)}</strong><span>{human(o.label)}</span>{o.explain ? <How explain={o.explain} steps={o.steps} /> : null}</div>)}</div> : null}
          {r.rows.length ? <div className="table-wrap"><table>
            <thead><tr><th />{r.columns.map((c: any) => <th key={c.name} className="num">{human(c.label)}</th>)}</tr></thead>
            <tbody>{r.rows.map((row: any) => <tr key={row.label} className="static"><th scope="row">{row.label}</th>{r.columns.map((c: any) => <td key={c.name} className="num">{showColumn(r.rows.map((x: any) => x.metrics[c.name]), row.metrics[c.name])}</td>)}</tr>)}</tbody>
          </table></div> : null}
        </section>
      ))}
    </div>
  );
}
function Settings({ ctx, about }: { ctx: Ctx; about: any }) {
  const [list, setList] = useState<any[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const load = useCallback(() => q("settings:list").then((all: any[]) => setList(all.filter((p) => !p.hidden || ctx.can("settings.write"))), (x) => ctx.toast.fail(x)), []);
  useEffect(() => { void load(); }, [load]);
  const owner = ctx.can("settings.write");
  return (
    <div className="stack">
      <header className="page-head"><div><h1>Settings</h1><p className="muted">The values your rules use. {owner ? "Changing one updates every calculation that uses it." : "Only an owner can change these."}</p></div></header>
      {!PARAMS.length ? <Empty title="No settings">Your spreadsheet had no separate settings; every rule is part of its records.</Empty> : list === null ? <p className="muted">Loading…</p> : (
        <section className="panel"><ul className="settings">{list.map((p) => (
          <li key={p.name}>
            <div><strong>{human(p.label)}</strong>{p.hidden ? <div className="small muted">From a sheet hidden in your spreadsheet; only owners see it</div> : null}{p.value !== p.initial ? <div className="small muted">Was {show(p.initial)} in your spreadsheet</div> : null}</div>
            {editing === p.name ? (
              <form className="inline" onSubmit={(x) => { x.preventDefault(); const v = typeof p.initial === "number" ? Number(value) : value; if (typeof p.initial === "number" && (value === "" || Number.isNaN(v))) return ctx.toast.fail(new Error(`${human(p.label)} must be a number`)); m("settings:set", { name: p.name, value: v }).then(async () => { await load(); await ctx.reload(); setEditing(null); ctx.toast.ok(`${human(p.label)} updated`); }, ctx.toast.fail); }}>
                <input autoFocus value={value} onChange={(x) => setValue(x.target.value)} aria-label={human(p.label)} inputMode={typeof p.initial === "number" ? "decimal" : undefined} />
                <button className="btn small primary">Save</button><button type="button" className="btn small" onClick={() => setEditing(null)}>Cancel</button>
              </form>
            ) : <div className="row"><span className="value">{show(p.value)}</span>{owner ? <button className="link-btn" onClick={() => { setEditing(p.name); setValue(String(p.value ?? "")); }}>Change</button> : null}</div>}
          </li>
        ))}</ul></section>
      )}
      {owner && ENTITIES.some((e) => e.hidden) ? <section className="panel"><h2>Supporting tables</h2><p className="muted small">Your spreadsheet kept these on hidden sheets. Calculations use them; only you see them listed.</p><ul className="settings">{ENTITIES.filter((e) => e.hidden).map((e) => <li key={e.name}><a href={href.list(e)}>{many(e)}</a></li>)}</ul></section> : null}
      <details className="more"><summary>About this app</summary>
        {about ? <dl className="facts">
          <div><dt>Built from</dt><dd>{about.source?.workbook}</dd></div>
          <div><dt>Specification version</dt><dd>{about.specVersion}</dd></div>
          <div><dt>Fingerprint</dt><dd className="mono">{String(about.specDigest).slice(0, 16)}</dd></div>
        </dl> : null}
        <p className="small muted">This app runs on its own. Its rules come from the approved specification; its data is yours.</p>
      </details>
    </div>
  );
}

// ---- Sign-in and the shell -------------------------------------------------------------------------------------------------
function SignIn({ about, env, providers, onDone }: { about: any; env: string; providers: { id: string; name: string }[]; onDone: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { void returned.then((why) => { if (why) setError(why); }); }, []);
  if (providers.length) return (
    <div className="center">
      <div className="panel signin">
        <h1>{about?.title ?? "Sign in"}</h1>
        {about?.purpose ? <p className="muted">{about.purpose}</p> : null}
        {error ? <div className="callout error" role="alert">{error}</div> : null}
        {providers.map((p) => <button type="button" className="btn primary" key={p.id} disabled={busy} onClick={() => { setBusy(true); client.signInWith(p.id); }}>Continue with {p.name}</button>)}
      </div>
    </div>
  );
  return (
    <div className="center">
      <form className="panel signin" onSubmit={async (x) => { x.preventDefault(); setBusy(true); setError(""); try { keys.set(token.trim()); const keyed = withKey(), s = await keyed.session(); if (!s.principal) throw new Error("That access key was not accepted"); client = keyed; onDone(); } catch (e) { keys.set(null); setError(plain(e)); } finally { setBusy(false); } }}>
        <h1>{about?.title ?? "Sign in"}</h1>
        {about?.purpose ? <p className="muted">{about.purpose}</p> : null}
        <p>Open this app from Spreadsheet Intelligence to sign in straight away, or enter the access key you were given.</p>
        <label htmlFor="key">Access key</label>
        <input id="key" value={token} onChange={(x) => setToken(x.target.value)} autoComplete="off" />
        {error ? <div className="callout error" role="alert">{error}</div> : null}
        <button className="btn primary" disabled={busy || !token.trim()}>{busy ? "Signing in…" : "Sign in"}</button>
        {env === "development" ? <details className="more"><summary>Development sign-in</summary><div className="row">{["olive", "eddie", "vera"].map((u) => <button type="button" className="btn small" key={u} onClick={async () => { try { await client.signInAsDevUser(u); onDone(); } catch (e) { setError(plain(e)); } }}>{u}</button>)}</div></details> : null}
      </form>
    </div>
  );
}

/** Signed in, but given no role here: nothing of the application is asked for or shown. */
function NoRole({ about, name, onSignOut }: { about: any; name: string; onSignOut: () => void }) {
  return (
    <div className="center">
      <div className="panel signin">
        <h1>You don't have access yet</h1>
        <p>You are signed in as {name}, but you have no role in {about?.title ?? "this application"}. Ask its owner to give you one, then open it again.</p>
        <button type="button" className="btn" onClick={onSignOut}>Sign out</button>
      </div>
    </div>
  );
}

function App() {
  const [session, setSession] = useState<any>(undefined);
  const [about, setAbout] = useState<any>(null);
  const [data, setData] = useState<Record<string, any[]> | null>(null);
  const [loadError, setLoadError] = useState<string>("");
  const [route, setRoute] = useState<Route>(parse);
  const [menu, setMenu] = useState(false);
  const toast = useToast();
  const check = useCallback(() => returned.then(whoIsHere).then(setSession, () => setSession({ principal: null })), []);
  // Asked again after signing out: the answer says how to sign in next time.
  const signOut = async () => { await client.signOut().catch(() => undefined); keys.set(null); setData(null); await check(); };
  useEffect(() => { void check(); q("meta:about").then(setAbout, () => undefined); }, [check]);
  useEffect(() => { const on = () => { setRoute(parse()); setMenu(false); }; addEventListener("hashchange", on); return () => removeEventListener("hashchange", on); }, []);
  const reload = useCallback(async () => {
    try {
      const lists = await Promise.all(ENTITIES.map((e) => q(`${e.collection}:list`)));
      setData(Object.fromEntries(ENTITIES.map((e, i) => [e.name, lists[i]]))); setLoadError("");
    } catch (e) { setLoadError(plain(e)); if ((e as any)?.code === "UNAUTHORIZED") void check(); }
  }, [check]);
  const signedIn = Boolean(session?.principal), hasRole = signedIn && (session.permissions ?? []).length > 0;
  useEffect(() => { if (hasRole) void reload(); }, [hasRole, reload]);
  // Others' changes appear without a reload: on returning to the window, on moving between screens, and every 10
  // seconds while the window is visible.
  useEffect(() => {
    if (!hasRole) return;
    const again = () => { if (document.visibilityState === "visible") void reload(); };
    const t = setInterval(again, 10_000);
    addEventListener("focus", again); addEventListener("hashchange", again); document.addEventListener("visibilitychange", again);
    return () => { clearInterval(t); removeEventListener("focus", again); removeEventListener("hashchange", again); document.removeEventListener("visibilitychange", again); };
  }, [hasRole, reload]);
  useEffect(() => { if (about?.title) document.title = about.title; }, [about]);
  const perms = useMemo(() => new Set<string>(session?.permissions ?? []), [session]);
  if (session === undefined) return null;
  if (!signedIn) return <SignIn about={about} env={session?.environment?.name ?? ""} providers={session?.accounts?.providers ?? []} onDone={() => void check()} />;
  if (!hasRole) return <NoRole about={about} name={session.principal.displayName ?? session.principal.id} onSignOut={() => void signOut()} />;
  const ctx: Ctx | null = data ? { data, reload, can: (p) => perms.has(p), toast } : null;
  const counts = data ? attention(data).filter((i) => i.tone === "warn").reduce((n, i) => n + i.count, 0) : 0;
  const nav = (
    <nav aria-label="Main">
      <a href="#/" aria-current={route.page === "home" ? "page" : undefined}>Home{counts ? <span className="pill">{counts}</span> : null}</a>
      {SHOWN.map((e) => <a key={e.name} href={href.list(e)} aria-current={"entity" in route && route.entity.name === e.name ? "page" : undefined}>{many(e)}</a>)}
      {REPORTS.length ? <a href="#/reports" aria-current={route.page === "reports" ? "page" : undefined}>{REPORTS.length === 1 ? human(REPORTS[0].label) : "Reports"}</a> : null}
      <a href="#/settings" aria-current={route.page === "settings" ? "page" : undefined}>Settings</a>
    </nav>
  );
  return (
    <div className="shell">
      <aside className={menu ? "side open" : "side"}>
        <div className="brand"><span className="mark">{(about?.title ?? "A").slice(0, 1).toUpperCase()}</span><span>{about?.title ?? ""}</span>
          <button className="menu" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>☰</button></div>
        {nav}
        <div className="who"><span>{session.principal.displayName ?? session.principal.id}<span className="muted"> · {session.principal.roles?.join(", ")}</span></span>
          <button className="link-btn" onClick={() => void signOut()}>Sign out</button></div>
      </aside>
      <main>
        {loadError ? <div className="callout error" role="alert">{loadError} <button className="btn small" onClick={() => void reload()}>Try again</button></div> : null}
        {!ctx ? (loadError ? null : <p className="muted">Loading your records…</p>) :
          route.page === "home" ? <Home ctx={ctx} about={about} /> :
          route.page === "list" ? <List key={route.entity.name + (route.filter ?? "")} ctx={ctx} e={route.entity} filter={route.filter} /> :
          route.page === "record" ? <Record key={route.id} ctx={ctx} e={route.entity} id={route.id} /> :
          route.page === "new" ? <Form key={`new${location.hash}`} ctx={ctx} e={route.entity} prefill={route.prefill} back={route.back} /> :
          route.page === "edit" ? <Form key={route.id} ctx={ctx} e={route.entity} id={route.id} /> :
          route.page === "reports" ? <Reports ctx={ctx} /> : <Settings ctx={ctx} about={about} />}
      </main>
      {toast.toast ? <div className={`toast ${toast.toast.tone}`} role="status" onClick={toast.clear}>{toast.toast.tone === "ok" ? "✓ " : ""}{toast.toast.text}</div> : null}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
