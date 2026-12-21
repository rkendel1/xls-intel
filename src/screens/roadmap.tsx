import { useState } from "react";
import { useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Avatar, Empty, Failure, STATUS, STATUSES, useMembers, useRun } from "../ui";

/** The roadmap: every feature by stage. Live: a change anyone makes shows here at once. */
export function Roadmap({ open }: { open(id: string): void }) {
  const auth = useAuth();
  const members = useMembers();
  const [search, setSearch] = useState("");
  const list = useQueryState(api.features.list, search.trim() ? { search: search.trim() } : {});
  const all = (list.data as any[]) ?? [];
  return (
    <div className="stack loose">
      <div className="page-head">
        <div><div className="eyebrow">Roadmap</div><h1>What we are building</h1></div>
        <input className="input" style={{ width: 240 }} placeholder="Search features" aria-label="Search features" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {auth.can("product.write") ? <NewFeature onCreated={open} /> : null}
      <Failure error={list.error} />
      <div className="board">
        {STATUSES.map((status) => {
          const here = all.filter((f) => f.status === status);
          return (
            <section key={status} className="column" aria-label={STATUS[status].label}>
              <div className="spread"><h3>{STATUS[status].label}</h3><span className="tiny muted">{here.length}</span></div>
              {here.map((f) => (
                <button key={f.id} className="card" onClick={() => open(f.id)}>
                  <span style={{ fontWeight: 600 }}>{f.title}</span>
                  {f.description ? <span className="small muted clamp">{f.description}</span> : null}
                  <span className="spread tiny muted">{f.owner ? <span className="row"><Avatar name={members.get(f.owner)?.name ?? f.owner} size={20} />{members.get(f.owner)?.name ?? f.owner}</span> : <span>Unassigned</span>}<span>{ago(f.updatedAt)}</span></span>
                </button>
              ))}
              {!here.length ? <p className="tiny muted" style={{ padding: "6px 2px" }}>Nothing here.</p> : null}
            </section>
          );
        })}
      </div>
      {list.data && !all.length && !search ? <Empty title="No features yet">Add the first thing you want to build.</Empty> : null}
    </div>
  );
}

function NewFeature({ onCreated }: { onCreated(id: string): void }) {
  const create = useMutation(api.features.create);
  const [title, setTitle] = useState("");
  const { busy, error, run } = useRun();
  return (
    <form className="row" onSubmit={(e) => { e.preventDefault(); void run(async () => { const { id } = (await create({ title: title.trim() })) as { id: string }; setTitle(""); onCreated(id); }); }}>
      <label className="sr" htmlFor="new-feature">New feature</label>
      <input id="new-feature" className="input grow" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="A feature or idea, e.g. “Export to CSV”" maxLength={140} />
      <button className="btn primary" disabled={busy || !title.trim()}>Add</button>
      <Failure error={error} />
    </form>
  );
}
