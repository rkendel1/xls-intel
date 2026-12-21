import { useQueryState } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import { describe } from "../shared/rules";

export interface SiteData {
  product: { name: string; tagline: string };
  page: { headline: string; subheadline: string; about: string; ctaLabel: string; ctaUrl: string; accent: string; showRoadmap: boolean; showChangelog: boolean };
  roadmap: Array<{ id: string; title: string; description: string; status: string }>;
  changelog: Array<{ id: string; title: string; notes: string; releasedAt: number; features: string[] }>;
}

const STAGE: Record<string, string> = { idea: "Exploring", planned: "Planned", building: "In progress" };

/** The public page, from its data alone. The live preview and the public address render the same component. */
export function SiteView({ site, slug }: { site: SiteData; slug?: string }) {
  const { page, product } = site;
  const accent = /^#[0-9a-f]{6}$/i.test(page.accent) ? page.accent : "#2f5d50";
  return (
    <div className="site" style={{ ["--site-accent" as string]: accent }}>
      <header className="site-nav"><span className="site-logo">{product.name.slice(0, 1).toUpperCase()}</span><strong>{product.name}</strong><span className="grow" />{slug ? <a className="site-link" href={`/p/${slug}/account`}>Customer sign in</a> : <span className="site-link">Customer sign in</span>}</header>
      <section className="site-hero">
        <h1>{page.headline || product.name}</h1>
        {page.subheadline ? <p className="site-sub">{page.subheadline}</p> : null}
        {page.ctaLabel ? (page.ctaUrl ? <a className="site-cta" href={page.ctaUrl} rel="noopener noreferrer">{page.ctaLabel}</a> : <span className="site-cta">{page.ctaLabel}</span>) : null}
      </section>
      {page.about ? <section className="site-section"><p className="site-about">{page.about}</p></section> : null}
      {page.showRoadmap ? (
        <section className="site-section">
          <h2>Roadmap</h2>
          {site.roadmap.length ? (
            <div className="site-roadmap">
              {["building", "planned", "idea"].map((st) => {
                const items = site.roadmap.filter((f) => f.status === st);
                return items.length ? (
                  <div key={st}>
                    <h3>{STAGE[st]}</h3>
                    {items.map((f) => <article key={f.id} className="site-card"><strong>{f.title}</strong>{f.description ? <p>{f.description}</p> : null}{slug ? <a className="site-link" href={`/p/${slug}/account`}>Follow</a> : null}</article>)}
                  </div>
                ) : null;
              })}
            </div>
          ) : <p className="site-muted">Nothing on the public roadmap yet.</p>}
        </section>
      ) : null}
      {page.showChangelog ? (
        <section className="site-section">
          <h2>Changelog</h2>
          {site.changelog.length ? site.changelog.map((r) => (
            <article key={r.id} className="site-release">
              <time>{new Date(r.releasedAt).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}</time>
              <div><strong>{r.title}</strong>{r.notes ? <p>{r.notes}</p> : null}{r.features.length ? <ul>{r.features.map((f) => <li key={f}>{f}</li>)}</ul> : null}</div>
            </article>
          )) : <p className="site-muted">No releases yet.</p>}
        </section>
      ) : null}
      <footer className="site-foot">{product.name}{product.tagline ? ` · ${product.tagline}` : ""}</footer>
    </div>
  );
}

/** /p/<slug>: what anyone sees, signed in or not. Live: a publish shows here without a reload. */
export function PublicSite({ slug }: { slug: string }) {
  const site = useQueryState(api.site.view, { slug });
  if (site.error) return <div className="center"><div className="welcome panel panel-pad"><h2>Not found</h2><p className="muted">{describe(site.error)}</p></div></div>;
  if (!site.data) return <div className="empty">Loading…</div>;
  return <SiteView site={site.data as SiteData} slug={slug} />;
}
