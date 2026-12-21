import { useState } from "react";
import { SignIn, useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import { describe } from "../shared/rules";
import type { SiteData } from "./site";

const STAGE: Record<string, string> = { idea: "Exploring", planned: "Planned", building: "In progress" };
const REQUEST: Record<string, string> = { new: "Received", reviewed: "Reviewed", planned: "Planned", declined: "Declined", shipped: "Shipped" };

function ago(at: number) {
  const d = Math.round((Date.now() - at) / 86_400_000);
  return d < 1 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
}

/**
 * /p/<slug>/account: the customer portal. Its own sign-in; an ordinary account that joins the product. With
 * ?preview, the product's team sees it as a brand-new customer would, read-only.
 */
export function Portal({ slug }: { slug: string }) {
  const auth = useAuth();
  const preview = new URLSearchParams(location.search).has("preview");
  const brand = useQueryState(api.site.view, { slug });
  const site = brand.data as SiteData | undefined;
  if (brand.error) return <Shell><div className="portal-card"><h2>Not found</h2><p>{describe(brand.error)}</p></div></Shell>;
  if (!site || auth.loading) return <Shell><p className="site-muted">Loading…</p></Shell>;
  if (!auth.user) {
    return (
      <Shell site={site} slug={slug}>
        <div className="portal-card portal-signin">
          <SignIn bare brand={{ name: site.product.name }} title={`Sign in to ${site.product.name}`} />
        </div>
      </Shell>
    );
  }
  return <Dashboard slug={slug} preview={preview} />;
}

function Shell({ site, slug, children }: { site?: SiteData; slug?: string; children: React.ReactNode }) {
  const auth = useAuth();
  const accent = site && /^#[0-9a-f]{6}$/i.test(site.page.accent) ? site.page.accent : "#2f5d50";
  return (
    <div className="site portal" style={{ ["--site-accent" as string]: accent }}>
      <header className="site-nav">
        <span className="site-logo">{site?.product.name.slice(0, 1).toUpperCase() ?? "·"}</span>
        <strong>{site?.product.name}</strong>
        <span className="grow" />
        {slug ? <a className="site-link" href={`/p/${slug}`}>Product page</a> : null}
        {auth.user ? <button className="site-link" onClick={() => void auth.signOut()}>Sign out</button> : null}
      </header>
      <main className="portal-main">{children}</main>
    </div>
  );
}

function Dashboard({ slug, preview }: { slug: string; preview: boolean }) {
  const auth = useAuth();
  const portal = useQueryState(api.customers.portal, { slug, ...(preview ? { preview: true } : {}) });
  const updates = useQueryState(api.activity.inbox, {});
  const join = useMutation(api.customers.join);
  const follow = useMutation(api.customers.follow);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); } catch (e) { setError(e); } finally { setBusy(false); } };
  const p = portal.data as any;
  if (portal.error) return <Shell slug={slug}><div className="portal-card"><p>{describe(portal.error)}</p></div></Shell>;
  if (!p) return <Shell slug={slug}><p className="site-muted">Loading…</p></Shell>;
  const site = p.site as SiteData;
  if (!p.customer) {
    return (
      <Shell site={site} slug={slug}>
        <div className="portal-card">
          <h1>Join {site.product.name}</h1>
          <p>{site.page.subheadline}</p>
          <p className="site-muted">As a customer you can follow what we are building, send us requests, and hear when things ship. Signed in as {auth.user?.displayName ?? auth.user?.id}.</p>
          <button className="site-cta" disabled={busy} onClick={() => void act(() => join({ slug }))}>Join as a customer</button>
          {error ? <p className="portal-error">{describe(error)}</p> : null}
        </div>
      </Shell>
    );
  }
  const mine = ((updates.data as any[]) ?? []).filter((n) => n.data?.slug === slug);
  return (
    <Shell site={site} slug={slug}>
      {p.preview ? <div className="portal-preview" role="status">Previewing as a new customer: this is what they see. Nothing can be changed here.</div> : null}
      <div className="portal-head">
        <div><h1>Welcome, {p.customer.name}</h1><p className="site-muted">Customer since {new Date(p.customer.joinedAt).toLocaleDateString()}</p></div>
        <span className={`portal-badge ${p.customer.access}`}>{p.customer.access === "pro" ? "Pro" : "Free"} access</span>
      </div>
      {error ? <p className="portal-error">{describe(error)}</p> : null}
      <div className="portal-grid">
        <section className="portal-card">
          <h2>Roadmap</h2>
          <p className="site-muted">Follow a feature to hear the moment it ships.</p>
          {site.roadmap.map((f) => {
            const on = p.follows.includes(f.id);
            return (
              <div key={f.id} className="portal-row">
                <div><strong>{f.title}</strong><div className="site-muted small">{STAGE[f.status] ?? f.status}</div></div>
                <button className={`portal-follow ${on ? "on" : ""}`} aria-pressed={on} disabled={busy || p.preview} onClick={() => void act(() => follow({ slug, featureId: f.id, on: !on }))}>{on ? "Following" : "Follow"}</button>
              </div>
            );
          })}
          {!site.roadmap.length ? <p className="site-muted">Nothing on the roadmap right now.</p> : null}
        </section>
        <section className="portal-card">
          <h2>Updates</h2>
          {mine.length ? mine.slice(0, 8).map((n) => <div key={n.id} className={`portal-update ${n.read ? "" : "unread"}`}><strong>{n.title}</strong>{n.body ? <p>{n.body}</p> : null}</div>) : <p className="site-muted">You will hear here when something you follow or asked for changes.</p>}
        </section>
        <Requests slug={slug} p={p} site={site} />
      </div>
    </Shell>
  );
}

function Requests({ slug, p, site }: { slug: string; p: any; site: SiteData }) {
  const submit = useMutation(api.customers.submit);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [featureId, setFeatureId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const send = async () => {
    setBusy(true); setError(null);
    try { await submit({ slug, title: title.trim(), body: body.trim(), ...(featureId ? { featureId } : {}) }); setTitle(""); setBody(""); setFeatureId(""); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <section className="portal-card portal-wide">
      <h2>Your requests</h2>
      <p className="site-muted">{p.open} of {p.limit} open requests on your {p.customer.access === "pro" ? "Pro" : "Free"} access.</p>
      <form className="portal-form" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void send(); }}>
        <input aria-label="Request" placeholder="What would make this better for you?" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={140} disabled={p.preview} />
        <textarea aria-label="Details" placeholder="Details (optional)" value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} disabled={p.preview} />
        <select aria-label="About a feature" value={featureId} onChange={(e) => setFeatureId(e.target.value)} disabled={p.preview}>
          <option value="">Not about a listed feature</option>
          {site.roadmap.map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}
        </select>
        <button className="site-cta" disabled={busy || !title.trim() || p.preview}>Send request</button>
        {error ? <p className="portal-error">{describe(error)}</p> : null}
      </form>
      {p.feedback.map((f: any) => (
        <div key={f.id} className="portal-row">
          <div><strong>{f.title}</strong><div className="site-muted small">Sent {ago(f.createdAt)}</div></div>
          <span className={`portal-status ${f.status}`}>{REQUEST[f.status]}</span>
        </div>
      ))}
    </section>
  );
}
