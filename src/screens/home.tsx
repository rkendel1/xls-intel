import { useState } from "react";
import { useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Avatar, describeEvent, Empty, Failure, StatusBadge, STATUSES, STATUS, useMembers, useRun, useTick, type Screen } from "../ui";

export function Home({ o, open, go }: { o: any; open(id: string): void; go(s: Screen): void }) {
  useTick();
  const auth = useAuth();
  const members = useMembers();
  const feed = useQueryState(api.activity.feed, { limit: 8 });
  const [editing, setEditing] = useState(false);
  const total = STATUSES.reduce((n, s) => n + (o.counts[s] ?? 0), 0);
  return (
    <div className="stack loose">
      <div className="page-head">
        <div><div className="eyebrow">{auth.tenant?.name}</div><h1>{o.product.name}</h1>{o.product.tagline ? <p className="muted" style={{ marginTop: 4 }}>{o.product.tagline}</p> : null}</div>
        {auth.can("product.manage") ? <button className="btn" onClick={() => setEditing(!editing)}>{editing ? "Close" : "Edit product"}</button> : null}
      </div>
      {editing ? <EditProduct product={o.product} onDone={() => setEditing(false)} /> : null}
      {members.size < 2 && auth.can("tenant.members.manage") ? (
        <div className="next">
          <div className="grow"><strong>Step 3 of 3 · Invite your team</strong><p>Products are built together. Invite people by e-mail; they choose to join or decline.</p></div>
          <button className="btn primary" onClick={() => go("team")}>Invite people</button>
        </div>
      ) : null}
      <section className="panel">
        <div className="measures" style={{ borderRadius: "var(--radius)" }}>
          {STATUSES.map((s) => <div key={s}><strong>{o.counts[s] ?? 0}</strong><span className="small muted">{STATUS[s].label}</span></div>)}
        </div>
      </section>
      <div className="grid-2">
        <div className="stack">
          <section className="panel">
            <div className="panel-head"><h2>Assigned to you</h2><button className="btn ghost small" onClick={() => go("roadmap")}>Roadmap →</button></div>
            {o.mine.length ? (
              <div className="list">{o.mine.map((f: any) => <FeatureRow key={f.id} f={f} members={members} open={open} />)}</div>
            ) : <Empty title="Nothing assigned to you">{total ? "Pick something up on the roadmap." : "Add the first feature on the roadmap."}</Empty>}
          </section>
          <section className="panel">
            <div className="panel-head"><h2>Recently changed</h2></div>
            {o.recent.length ? <div className="list">{o.recent.map((f: any) => <FeatureRow key={f.id} f={f} members={members} open={open} />)}</div> : <Empty title="No features yet" />}
          </section>
        </div>
        <section className="panel">
          <div className="panel-head"><h2>Activity</h2><button className="btn ghost small" onClick={() => go("activity")}>All →</button></div>
          <Failure error={feed.error} />
          <div className="list">
            {((feed.data as any[]) ?? []).map((e) => (
              <button key={e.id} className="tl-item item click" onClick={() => e.data.id && e.type.startsWith("feature.") && e.type !== "feature.removed" ? open(e.data.id) : undefined}>
                <Avatar name={members.get(e.actor)?.name ?? e.actor} size={26} />
                <span className="small"><strong>{members.get(e.actor)?.name ?? e.actor}</strong> {describeEvent(e.type, e.data)}</span>
                <span className="tiny muted">{ago(e.at)}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

export function FeatureRow({ f, members, open }: { f: any; members: Map<string, { name: string }>; open(id: string): void }) {
  return (
    <button className="item click" onClick={() => open(f.id)}>
      <div className="grow stack tight">
        <span style={{ fontWeight: 600 }}>{f.title}</span>
        <span className="row tiny muted"><StatusBadge status={f.status} />{f.owner ? <span>{members.get(f.owner)?.name ?? f.owner}</span> : <span>Unassigned</span>}<span>· {ago(f.updatedAt)}</span></span>
      </div>
    </button>
  );
}

function EditProduct({ product, onDone }: { product: any; onDone(): void }) {
  const update = useMutation(api.product.update);
  const [name, setName] = useState(product.name);
  const [tagline, setTagline] = useState(product.tagline);
  const [description, setDescription] = useState(product.description);
  const { busy, error, run } = useRun();
  return (
    <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { await update({ name, tagline, description }); onDone(); }); }}>
      <div className="field"><label htmlFor="e-name">Name</label><input id="e-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></div>
      <div className="field"><label htmlFor="e-tag">One line</label><input id="e-tag" className="input" value={tagline} onChange={(e) => setTagline(e.target.value)} maxLength={160} /></div>
      <div className="field"><label htmlFor="e-desc">Description</label><textarea id="e-desc" className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} /></div>
      <Failure error={error} />
      <div><button className="btn primary" disabled={busy}>Save</button></div>
    </form>
  );
}

