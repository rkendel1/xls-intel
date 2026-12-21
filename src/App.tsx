import { useEffect, useState } from "react";
import { useFeltKit } from "@feltdb/feltkit/react";
import { AcceptInvitation, SignIn, TenantSwitcher, useAuth, useAuthRedirect, useConnectionState, useMutation, useQueryState, useTenant } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import { ThemeToggle } from "./theme";
import { Failure, Loading, useRun, type Screen } from "./ui";
import { Home } from "./screens/home";
import { Roadmap } from "./screens/roadmap";
import { Activity, Inbox } from "./screens/activity";
import { Team } from "./screens/team";
import { FeatureDrawer } from "./screens/feature";
import { PublicPage } from "./screens/page";
import { PublicSite } from "./site";
import { Portal } from "./portal";
import { Customers } from "./screens/customers";
import { Agent, useAgentSessions } from "./screens/agent";

export function App() {
  const [, slug, account] = /^\/p\/([a-z0-9-]{1,40})(\/account)?\/?$/.exec(location.pathname) ?? [];
  if (slug) return account ? <Portal slug={slug} /> : <PublicSite slug={slug} />;
  return <Workspace />;
}

function Workspace() {
  const auth = useAuth();
  const { redirect } = useAuthRedirect();
  if (auth.loading) return <Loading label="Opening SaaSKit" />;
  if (!auth.user) {
    return (
      <div className="center">
        <div className="welcome">
          {redirect?.kind === "invitation" ? <AcceptInvitation brand={{ name: "SaaSKit" }} /> : <SignIn brand={{ name: "SaaSKit" }} title="Sign in to SaaSKit" />}
        </div>
      </div>
    );
  }
  if (!auth.tenant) return <ChooseOrganization />;
  return <Organization key={auth.tenant.id} />;
}

/** Signed in, in no organization yet: accept an invitation, open one of yours, or start one. */
function ChooseOrganization() {
  const tenant = useTenant();
  const [name, setName] = useState("");
  const { busy, error, run } = useRun();
  return (
    <div className="center">
      <div className="welcome">
        <div>
          <div className="eyebrow">SaaSKit</div>
          <h1>Build your product. Bring your team together.</h1>
          <p className="muted" style={{ marginTop: 8 }}>An organization holds your product, the team that builds it, and everything you plan, discuss and decide about it.</p>
        </div>
        <AcceptInvitation brand={{ name: "SaaSKit" }} />
        {tenant.tenants.length ? (
          <div className="panel">
            <div className="panel-head"><h2>Your organizations</h2></div>
            <div className="list">
              {tenant.tenants.map((t) => (
                <button key={t.id} className="item click" onClick={() => run(() => tenant.switchTo(t.id))}>
                  <div className="grow"><div style={{ fontWeight: 600 }}>{t.name}</div><div className="small muted">{t.role}</div></div>
                  <span className="btn small">Open</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void run(() => tenant.create(name.trim())); }}>
          <div className="eyebrow">Step 1 of 3</div>
          <h2>Create your organization</h2>
          <div className="field">
            <label htmlFor="org-name">Organization name</label>
            <input id="org-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Inc." required maxLength={80} />
          </div>
          <Failure error={error ?? tenant.error} />
          <div><button className="btn primary" disabled={busy || !name.trim()}>Create organization</button></div>
        </form>
      </div>
    </div>
  );
}

const NAV: Array<{ id: Screen; label: string; icon: string }> = [
  { id: "home", label: "Home", icon: "◎" },
  { id: "roadmap", label: "Roadmap", icon: "▦" },
  { id: "site", label: "Public page", icon: "◫" },
  { id: "customers", label: "Customers", icon: "♥" },
  { id: "agent", label: "Agent", icon: "✦" },
  { id: "activity", label: "Activity", icon: "↻" },
  { id: "inbox", label: "Inbox", icon: "✉" },
  { id: "team", label: "Team", icon: "☺" },
];

function route(): { screen: Screen; feature: string | null } {
  const [id, , feature] = location.hash.replace(/^#\/?/, "").split("/");
  const screen = NAV.some((n) => n.id === id) ? (id as Screen) : "home";
  return { screen, feature: feature ?? null };
}

function Organization() {
  const auth = useAuth();
  const overview = useQueryState(api.product.overview, {});
  const unread = useQueryState(api.activity.inbox, { unread: true });
  const requests = useQueryState(api.customers.inbox, { status: "new" });
  const sessions = useAgentSessions();
  const [at, setAt] = useState(route);
  const live = useConnectionState();
  useEffect(() => {
    const on = () => setAt(route());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const go = (screen: Screen) => { location.hash = `/${screen}`; scrollTo({ top: 0 }); };
  const open = (feature: string | null) => { location.hash = feature ? `/${at.screen}/feature/${feature}` : `/${at.screen}`; };
  if (overview.error) return <div className="center"><Failure error={overview.error} /></div>;
  if (overview.data === undefined) return <Loading label="Opening the organization" />;
  if (overview.data === null) return <Setup canManage={auth.can("product.manage")} />;
  const o = overview.data as any;
  const counts: Partial<Record<Screen, number>> = { inbox: ((unread.data as any[]) ?? []).length, customers: ((requests.data as any[]) ?? []).length, agent: sessions.waiting };
  return (
    <div className="shell">
      <aside className="side" aria-label="Organization">
        <div className="brand"><span className="brand-mark">{o.product.name.slice(0, 1).toUpperCase()}</span><span className="clip">{o.product.name}</span></div>
        <TenantSwitcher allowCreate />
        <ViewAs />
        <nav className="nav">
          {NAV.map((n) => (
            <button key={n.id} aria-current={at.screen === n.id ? "page" : undefined} onClick={() => go(n.id)}>
              <span aria-hidden>{n.icon}</span>{n.label}
              {counts[n.id] ? <span className="count" aria-label={`${counts[n.id]} unread`}>{counts[n.id]}</span> : null}
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <span className={`live ${live ? "" : "off"}`}>{live ? "Live" : "Reconnecting"}</span>
          <div className="spread small">
            <span className="clip">{auth.user?.displayName ?? auth.user?.id}</span>
            <button className="btn ghost small" onClick={() => void auth.signOut()}>Sign out</button>
          </div>
          <ThemeToggle />
        </div>
      </aside>
      <main className="main">
        <PreviewBanner />
        <div className="mobile-head">
          <div className="brand"><span className="brand-mark">{o.product.name.slice(0, 1).toUpperCase()}</span>{o.product.name}</div>
          <span className={`live ${live ? "" : "off"}`}>{live ? "Live" : "Reconnecting"}</span>
        </div>
        {at.screen === "home" && <Home o={o} open={open} go={go} />}
        {at.screen === "roadmap" && <Roadmap open={open} />}
        {at.screen === "site" && <PublicPage />}
        {at.screen === "customers" && <Customers open={open} />}
        {at.screen === "agent" && <Agent sessions={sessions} prompt={null} onPromptUsed={() => undefined} />}
        {at.screen === "activity" && <Activity open={open} />}
        {at.screen === "inbox" && <Inbox open={open} />}
        {at.screen === "team" && <Team />}
      </main>
      {at.feature ? <FeatureDrawer key={at.feature} id={at.feature} onClose={() => open(null)} /> : null}
      <nav className="tabs" aria-label="Organization">
        {NAV.map((n) => (
          <button key={n.id} aria-current={at.screen === n.id ? "page" : undefined} onClick={() => go(n.id)}>
            <span aria-hidden style={{ fontSize: 17 }}>{n.icon}</span>{n.label}
            {counts[n.id] ? <span className="dot" /> : null}
          </button>
        ))}
      </nav>
    </div>
  );
}

const AUDIENCES: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member", viewer: "Viewer", agent: "The product agent" };

/**
 * View as: an owner or admin sees the app exactly as a lower role does. The server answers as that role and refuses
 * every change until the preview ends, so this is the real experience, not a guess at it.
 */
function ViewAs() {
  const auth = useAuth();
  const client = useFeltKit();
  const { busy, error, run } = useRun();
  const site = useQueryState(api.site.draft, {});
  const roles = auth.tenancy?.roles ?? [];
  const mine = auth.preview?.actualRole ?? auth.tenant?.role;
  const below = mine ? roles.slice(roles.indexOf(mine) + 1) : [];
  if (!mine) return null;
  const d = site.data as { live: boolean; slug: string } | undefined;
  const choose = (value: string) => {
    // The public page is what a signed-out visitor gets from the server: open the real address.
    if (value === "public") return void window.open(`/p/${d?.slug}`, "_blank", "noopener");
    if (value === "customer") return void window.open(`/p/${d?.slug}/account?preview`, "_blank", "noopener");
    void run(() => client.previewRole(value || null));
  };
  return (
    <div className="field view-as">
      <label htmlFor="view-as">View as</label>
      <select id="view-as" className="select" disabled={busy} value={auth.preview?.role ?? ""} onChange={(e) => choose(e.target.value)}>
        <option value="">{AUDIENCES[mine] ?? mine} (you)</option>
        {below.length ? <optgroup label="Your team">{below.map((r) => <option key={r} value={r}>{AUDIENCES[r] ?? r}</option>)}</optgroup> : null}
        <optgroup label="Outside">
          <option value="public" disabled={!d?.live}>Public visitor{d?.live ? " ↗" : " (publish the page first)"}</option>
          <option value="customer" disabled={!d?.live}>Customer{d?.live ? " ↗" : " (publish the page first)"}</option>
        </optgroup>
      </select>
      <Failure error={error} />
    </div>
  );
}

function PreviewBanner() {
  const auth = useAuth();
  const client = useFeltKit();
  const { busy, run } = useRun();
  if (!auth.preview) return null;
  return (
    <div className="preview-banner" role="status">
      <span>Viewing as <strong>{AUDIENCES[auth.preview.role] ?? auth.preview.role}</strong>: you see exactly what they see. Nothing can be changed while you preview.</span>
      <button className="btn small" disabled={busy} onClick={() => void run(() => client.previewRole(null))}>Stop previewing</button>
    </div>
  );
}

/** Step 2: the product this organization builds. */
function Setup({ canManage }: { canManage: boolean }) {
  const auth = useAuth();
  const setup = useMutation(api.product.setup);
  const [name, setName] = useState(auth.tenant?.name ?? "");
  const [tagline, setTagline] = useState("");
  const [description, setDescription] = useState("");
  const [starter, setStarter] = useState(true);
  const { busy, error, run } = useRun();
  if (!canManage) return <div className="center"><div className="welcome panel panel-pad"><h2>{auth.tenant?.name}</h2><p className="muted">An owner or admin is setting up this organization's product. It opens here as soon as they do.</p></div></div>;
  return (
    <div className="center">
      <form className="welcome" onSubmit={(e) => { e.preventDefault(); void run(() => setup({ name: name.trim(), tagline: tagline.trim(), description: description.trim(), starter })); }}>
        <div>
          <div className="eyebrow">Step 2 of 3 · {auth.tenant?.name}</div>
          <h1>What are you building?</h1>
        </div>
        <div className="panel panel-pad stack">
          <div className="field"><label htmlFor="p-name">Product name</label><input id="p-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></div>
          <div className="field"><label htmlFor="p-tagline">One line about it</label><input id="p-tagline" className="input" value={tagline} onChange={(e) => setTagline(e.target.value)} maxLength={160} placeholder="Notes your whole team keeps up to date" /></div>
          <div className="field"><label htmlFor="p-desc">Description</label><textarea id="p-desc" className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} placeholder="Who it is for and what it does" /></div>
          <label className="row small"><input type="checkbox" checked={starter} onChange={(e) => setStarter(e.target.checked)} /> Add three example features to the roadmap (edit or delete them later)</label>
          <Failure error={error} />
          <div className="row"><button className="btn primary" disabled={busy || !name.trim()}>{busy ? "Creating…" : "Create the product"}</button><span className="small muted">Next: invite your team.</span></div>
        </div>
      </form>
    </div>
  );
}
