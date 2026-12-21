/**
 * Spreadsheet Intelligence: sign in, choose an organization, then work a project through seven screens:
 * Upload → Understanding → Proposed process → Approval → Generation → Deployment → Evolution.
 */
import { useEffect, useState } from "react";
import { AcceptInvitation, SignIn, TenantSwitcher, useAuth, useAuthRedirect, useConnectionState, useMutation, useQueryState, useTenant } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import { ThemeToggle } from "./theme";
import { Badge, Empty, Failure, Loading, useRun } from "./ui";
import { Upload, NewProject } from "./screens/upload";
import { Understanding } from "./screens/understanding";
import { Process } from "./screens/process";
import { Approval } from "./screens/approval";
import { Generation } from "./screens/generation";
import { Deployment } from "./screens/deployment";
import { Evolution } from "./screens/evolution";

const BRAND = { name: "Spreadsheet Intelligence" };

export function App() {
  const auth = useAuth();
  const { redirect } = useAuthRedirect();
  if (auth.loading) return <Loading label="Opening Spreadsheet Intelligence" />;
  if (!auth.user) {
    return (
      <div className="center"><div className="welcome">
        <div><div className="eyebrow">Spreadsheet Intelligence</div><h1>Turn the spreadsheet that runs your business into an application you own.</h1></div>
        {redirect?.kind === "invitation" ? <AcceptInvitation brand={BRAND} /> : <SignIn brand={BRAND} title="Sign in" />}
      </div></div>
    );
  }
  if (!auth.tenant) return <ChooseOrganization />;
  return <Organization key={auth.tenant.id} />;
}

function ChooseOrganization() {
  const tenant = useTenant();
  const [name, setName] = useState("");
  const { busy, error, run } = useRun();
  return (
    <div className="center"><div className="welcome">
      <div><div className="eyebrow">Spreadsheet Intelligence</div><h1>Your organization</h1>
        <p className="muted">Workbooks, findings, specifications and applications belong to an organization and are never visible to another.</p></div>
      <AcceptInvitation brand={BRAND} />
      {tenant.tenants.length ? (
        <div className="panel"><div className="list">
          {tenant.tenants.map((t) => (
            <button key={t.id} className="item click" onClick={() => run(() => tenant.switchTo(t.id))}>
              <div className="grow"><div style={{ fontWeight: 600 }}>{t.name}</div><div className="small muted">{t.role}</div></div><span className="btn small">Open</span>
            </button>
          ))}
        </div></div>
      ) : null}
      <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void run(() => tenant.create(name.trim())); }}>
        <h2>Create an organization</h2>
        <div className="field"><label htmlFor="org">Name</label><input id="org" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></div>
        <Failure error={error ?? tenant.error} />
        <div><button className="btn primary" disabled={busy || !name.trim()}>Create</button></div>
      </form>
    </div></div>
  );
}

export const SCREENS = [
  { id: "upload", label: "Upload" },
  { id: "understanding", label: "Understanding" },
  { id: "process", label: "Proposed process" },
  { id: "approval", label: "Approval" },
  { id: "generation", label: "Generation" },
  { id: "deployment", label: "Deployment" },
  { id: "evolution", label: "Evolution" },
] as const;
export type ScreenId = (typeof SCREENS)[number]["id"];

function route(): { project: string | null; screen: ScreenId } {
  const [, project, screen] = /^#\/p\/([^/]+)(?:\/([a-z]+))?/.exec(location.hash) ?? [];
  return { project: project ?? null, screen: (SCREENS.some((s) => s.id === screen) ? screen : "upload") as ScreenId };
}
export const go = (project: string | null, screen?: ScreenId) => { location.hash = project ? `/p/${project}/${screen ?? "upload"}` : "/"; scrollTo({ top: 0 }); };

function Organization() {
  const auth = useAuth();
  const live = useConnectionState();
  const projects = useQueryState(api.projects.list, {});
  const [at, setAt] = useState(route);
  useEffect(() => { const on = () => setAt(route()); addEventListener("hashchange", on); return () => removeEventListener("hashchange", on); }, []);
  const list = (projects.data as any[] | undefined) ?? [];
  return (
    <div className="shell">
      <aside className="side" aria-label="Projects">
        <div className="brand"><span className="brand-mark">S</span><span className="clip">Spreadsheet Intelligence</span></div>
        <TenantSwitcher allowCreate />
        <nav className="nav">
          <button aria-current={!at.project ? "page" : undefined} onClick={() => go(null)}><span aria-hidden>＋</span>New project</button>
          {list.map((p) => (
            <button key={p.id} aria-current={at.project === p.id ? "page" : undefined} onClick={() => go(p.id, at.screen)}>
              <span aria-hidden>▤</span><span className="clip grow" title={p.name}>{p.name}</span><Badge value={p.status} />
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <span className={`live ${live ? "" : "off"}`}>{live ? "Live" : "Reconnecting"}</span>
          <div className="spread small"><span className="clip">{auth.user?.displayName ?? auth.user?.id} · {auth.tenant?.role}</span>
            <button className="btn ghost small" onClick={() => void auth.signOut()}>Sign out</button></div>
          <ThemeToggle />
        </div>
      </aside>
      <main className="main">
        <Failure error={projects.error} />
        {at.project ? <ProjectView key={at.project} id={at.project} screen={at.screen} /> : <NewProject onCreated={(id) => go(id, "upload")} />}
      </main>
    </div>
  );
}

function ProjectView({ id, screen }: { id: string; screen: ScreenId }) {
  const view = useQueryState(api.projects.get, { id });
  if (view.error) return <Failure error={view.error} />;
  if (view.data === undefined) return <Loading label="Opening the project" />;
  const v = view.data as any;
  const p = v.project;
  const done: Record<ScreenId, boolean> = {
    upload: !!v.analysis,
    understanding: !!v.analysis && !!v.spec && v.spec.blocking.length === 0,
    process: !!p.approvedSpec,
    approval: !!p.approvedSpec,
    generation: v.generations.some((g: any) => g.status === "live"),
    deployment: v.deployments.some((d: any) => d.status === "running"),
    evolution: false,
  };
  const STATUS_WORDS: Record<string, string> = { new: "Getting started", analyzing: "Reading your workbook", rejected: "Workbook not accepted", ready: "Ready for your review", approved: "Approved, ready to launch", generating: "Building your app", live: "Your app is live", failed: "Needs attention" };
  return (
    <div>
      <div className="page-head spread">
        <div><div className="eyebrow">{p.forkedFrom ? `Forked from ${p.forkedFrom.name}` : "Project"}</div><h1>{p.name}</h1></div>
        <Badge value={p.status} label={STATUS_WORDS[p.status] ?? p.status} />
      </div>
      <nav className="steps" aria-label="Steps">
        {SCREENS.map((s, i) => <button key={s.id} className={done[s.id] ? "done" : ""} aria-current={screen === s.id ? "page" : undefined} onClick={() => go(id, s.id)}><span className="n">{done[s.id] ? "✓" : i + 1}</span>{s.label}</button>)}
      </nav>
      {screen === "upload" && <Upload v={v} />}
      {screen === "understanding" && (p.analysisId ? <Understanding projectId={id} v={v} /> : <Empty title="Nothing to understand yet">Upload the workbook first.</Empty>)}
      {screen === "process" && (v.spec ? <Process projectId={id} /> : <Empty title="No specification yet">It is written once the workbook is analysed.</Empty>)}
      {screen === "approval" && (v.spec ? <Approval projectId={id} v={v} /> : <Empty title="Nothing to approve yet" />)}
      {screen === "generation" && <Generation projectId={id} v={v} />}
      {screen === "deployment" && <Deployment projectId={id} v={v} />}
      {screen === "evolution" && <Evolution projectId={id} v={v} />}
    </div>
  );
}
export { useMutation };
