import { useEffect, useRef, useState } from "react";
import { useAuth, useFeltKit, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Avatar, Failure, Loading, STATUS, STATUSES, useMembers, useRun, useTick } from "../ui";

const EMOJI = ["👍", "🎉", "❤️", "👀", "🚀"] as const;

/** One feature: its description, stage and owner, the discussion, decisions, and who else has it open. */
export function FeatureDrawer({ id, onClose }: { id: string; onClose(): void }) {
  useTick();
  const auth = useAuth();
  const members = useMembers();
  const view = useQueryState(api.features.get, { id });
  usePresence(id, !auth.preview);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [onClose]);
  const v = view.data as any;
  const me = auth.user?.id;
  return (
    <>
      <div className="drawer-bg" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={v?.feature.title ?? "Feature"}>
        <div className="panel-head">
          <div className="row">{v ? <span className="row" aria-label="Viewing now">{v.viewers.map((p: any) => <Avatar key={p.id} name={members.get(p.id)?.name ?? p.name} size={24} />)}<span className="tiny muted">{v.viewers.length > 1 ? `${v.viewers.length} here now` : "Only you"}</span></span> : null}</div>
          <button className="btn ghost small" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {view.error ? <div className="drawer-body"><Failure error={view.error} /></div> : !v ? <Loading /> : (
          <div className="drawer-body">
            <Details v={v} members={members} />
            <Reactions subject={id} reactions={v.reactions} me={me} canReact={auth.can("product.discuss")} />
            <Attachments featureId={id} canWrite={auth.can("product.write")} canManage={auth.can("product.manage")} me={me} />
            <Demand featureId={id} />
            <Decisions v={v} members={members} canDecide={auth.can("product.decide")} />
            <Discussion v={v} members={members} me={me} canDiscuss={auth.can("product.discuss")} canModerate={auth.can("product.manage")} />
          </div>
        )}
      </aside>
    </>
  );
}

/** Hold a presence lease on this feature while it is open; it ends when it closes (or ~30 s after the tab dies). Not while previewing another role: a preview is not being there. */
function usePresence(featureId: string, enabled: boolean) {
  const here = useMutation(api.discussion.here);
  const away = useMutation(api.discussion.away);
  useEffect(() => {
    if (!enabled) return;
    let lease: string | null = null;
    let live = true;
    const hold = () => here({ featureId }).then((r: any) => { lease = r.id; if (!live) void away({ id: r.id }); }).catch(() => undefined);
    void hold();
    const t = setInterval(hold, 15_000);
    return () => { live = false; clearInterval(t); if (lease) void away({ id: lease }).catch(() => undefined); };
  }, [featureId, enabled]);
}

function Details({ v, members }: { v: any; members: Map<string, { name: string }> }) {
  const auth = useAuth();
  const update = useMutation(api.features.update);
  const f = v.feature;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(f.title);
  const [description, setDescription] = useState(f.description);
  const base = useRef(f.revision);
  const { busy, error, run, clear } = useRun();
  const canWrite = auth.can("product.write");
  const change = (patch: Record<string, unknown>) => run(() => update({ id: f.id, revision: f.revision, ...patch }));
  const startEdit = () => { setTitle(f.title); setDescription(f.description); base.current = f.revision; clear(); setEditing(true); };
  const stale = editing && f.revision !== base.current;
  return (
    <section className="stack">
      {editing ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { await update({ id: f.id, revision: base.current, title: title.trim(), description: description.trim() }); setEditing(false); }); }}>
          <input className="input" aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={140} style={{ fontWeight: 600, fontSize: 18 }} />
          <textarea className="textarea" aria-label="Description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={8000} style={{ minHeight: 140 }} />
          {stale ? <div className="error" role="status">{f.updatedBy.name ?? "Someone"} changed this feature while you were editing. Saving will be refused; copy what you need, then edit again.</div> : null}
          <div className="row"><button className="btn primary" disabled={busy || !title.trim()}>Save</button><button type="button" className="btn" onClick={() => setEditing(false)}>Cancel</button></div>
        </form>
      ) : (
        <div className="stack tight">
          <div className="spread"><h2 style={{ fontSize: 21 }}>{f.title}</h2>{canWrite ? <button className="btn small" onClick={startEdit}>Edit</button> : null}</div>
          <p className="small" style={{ whiteSpace: "pre-wrap", color: "var(--ink-2)" }}>{f.description || <span className="muted">No description yet.</span>}</p>
          <span className="tiny muted">Changed {ago(f.updatedAt)} by {members.get(f.updatedBy.id)?.name ?? f.updatedBy.name ?? f.updatedBy.id}</span>
        </div>
      )}
      <div className="grid-fields">
        <div className="field">
          <label htmlFor="f-status">Stage</label>
          <select id="f-status" className="select" value={f.status} disabled={!canWrite || busy} onChange={(e) => void change({ status: e.target.value })}>
            {STATUSES.map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="f-owner">Owner</label>
          <select id="f-owner" className="select" value={f.owner ?? ""} disabled={!canWrite || busy} onChange={(e) => void change({ owner: e.target.value || null })}>
            <option value="">Unassigned</option>
            {[...members.entries()].map(([pid, m]) => <option key={pid} value={pid}>{m.name}</option>)}
          </select>
        </div>
      </div>
      {auth.can("product.manage") ? <PublicToggle f={f} /> : f.public ? <span className="badge accent">On the public roadmap</span> : null}
      <Failure error={error} />
    </section>
  );
}

/** Files on the feature: uploaded through a link the server fixes to this feature, opened through short-lived links. */
function Attachments({ featureId, canWrite, canManage, me }: { featureId: string; canWrite: boolean; canManage: boolean; me?: string }) {
  const client = useFeltKit();
  const list = useQueryState(api.attachments.list, { featureId });
  const uploadLink = useMutation(api.attachments.uploadLink);
  const attach = useMutation(api.attachments.attach);
  const remove = useMutation(api.attachments.remove);
  const { busy, error, run } = useRun();
  const files = (list.data as any[]) ?? [];
  const upload = (file: File) => run(async () => {
    const link = (await uploadLink({ featureId, name: file.name, contentType: file.type || "application/octet-stream" })) as { url: string };
    const uploaded = await client.uploadFile(link, file, { name: file.name, contentType: file.type });
    await attach({ featureId, fileId: uploaded.id });
  });
  const openFile = (id: string) => run(async () => {
    const link = (await client.query(api.attachments.open, { id })) as { url: string };
    window.open(client.fileUrl(link), "_blank", "noopener");
  });
  if (!files.length && !canWrite) return null;
  return (
    <section className="stack tight">
      <div className="spread"><h3>Attachments</h3>{canWrite ? <label className="btn small">{busy ? "Uploading…" : "Attach a file"}<input type="file" className="sr" aria-label="Attach a file" accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,text/plain,text/markdown,text/csv" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} /></label> : null}</div>
      {files.map((a) => (
        <div key={a.id} className="attachment">
          {a.contentType.startsWith("image/") ? <Thumb id={a.id} name={a.name} /> : <span className="attachment-icon" aria-hidden>▤</span>}
          <div className="grow stack tight"><button className="btn ghost small" style={{ justifyContent: "flex-start", padding: 0 }} onClick={() => void openFile(a.id)}>{a.name}</button><span className="tiny muted">{Math.max(1, Math.round(a.size / 1024))} KB · {a.addedBy.name ?? a.addedBy.id}</span></div>
          {a.addedBy.id === me || canManage ? <button className="btn ghost small" onClick={() => void run(() => remove({ id: a.id }))} aria-label={`Remove ${a.name}`}>Remove</button> : null}
        </div>
      ))}
      {!files.length ? <p className="small muted">No files yet. Images, PDFs and text up to 5 MB.</p> : null}
      <Failure error={error} />
    </section>
  );
}

/** An image attachment's preview, through its own short-lived link. */
function Thumb({ id, name }: { id: string; name: string }) {
  const client = useFeltKit();
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    client.query(api.attachments.open, { id }).then((link: any) => live && setSrc(client.fileUrl(link))).catch(() => undefined);
    return () => { live = false; };
  }, [client, id]);
  return src ? <img className="attachment-thumb" src={src} alt={name} /> : <span className="attachment-icon" aria-hidden>▧</span>;
}

/** Customer demand: who follows this feature, and the requests linked to it. */
function Demand({ featureId }: { featureId: string }) {
  const demand = useQueryState(api.customers.demand, { featureId });
  const d = demand.data as { followers: number; requests: Array<{ id: string; title: string; customerName: string; status: string }> } | undefined;
  if (!d || (!d.followers && !d.requests.length)) return null;
  return (
    <section className="stack tight">
      <h3>Customer demand</h3>
      <span className="small">{d.followers} customer{d.followers === 1 ? "" : "s"} following · {d.requests.length} linked request{d.requests.length === 1 ? "" : "s"}</span>
      {d.requests.map((r) => <span key={r.id} className="small muted">“{r.title}” · {r.customerName} · {r.status}</span>)}
    </section>
  );
}

function PublicToggle({ f }: { f: any }) {
  const show = useMutation(api.site.showFeature);
  const { busy, error, run } = useRun();
  return (
    <div className="stack tight">
      <label className="row small"><input type="checkbox" checked={Boolean(f.public)} disabled={busy} onChange={(e) => void run(() => show({ id: f.id, public: e.target.checked }))} /> Show on the public roadmap <span className="tiny muted">(title, description and stage only)</span></label>
      <Failure error={error} />
    </div>
  );
}

function Reactions({ subject, reactions, me, canReact, compact }: { subject: string; reactions: any[]; me?: string; canReact: boolean; compact?: boolean }) {
  const react = useMutation(api.discussion.react);
  const { run } = useRun();
  const mine = reactions.filter((r) => r.subject === subject);
  const shown = compact ? EMOJI.filter((e) => e === "👍" || mine.some((r) => r.emoji === e)) : EMOJI;
  if (!shown.length && !canReact) return null;
  return (
    <div className="chips" aria-label="Reactions">
      {shown.map((e) => {
        const n = mine.filter((r) => r.emoji === e).length;
        const on = mine.some((r) => r.emoji === e && r.by === me);
        return <button key={e} className="chip" aria-pressed={on} disabled={!canReact} onClick={() => void run(() => react({ subject, emoji: e }))}>{e}{n ? ` ${n}` : ""}</button>;
      })}
    </div>
  );
}

function Decisions({ v, members, canDecide }: { v: any; members: Map<string, { name: string }>; canDecide: boolean }) {
  const decide = useMutation(api.discussion.decide);
  const [open, setOpen] = useState(false);
  const [decision, setDecision] = useState("");
  const [rationale, setRationale] = useState("");
  const { busy, error, run } = useRun();
  if (!v.decisions.length && !canDecide) return null;
  return (
    <section className="stack tight">
      <div className="spread"><h3>Decisions</h3>{canDecide && !open ? <button className="btn small" onClick={() => setOpen(true)}>Record a decision</button> : null}</div>
      {open ? (
        <form className="stack panel panel-pad" onSubmit={(e) => { e.preventDefault(); void run(async () => { await decide({ featureId: v.feature.id, decision: decision.trim(), rationale: rationale.trim() }); setDecision(""); setRationale(""); setOpen(false); }); }}>
          <input className="input" aria-label="Decision" placeholder="What did you decide?" value={decision} onChange={(e) => setDecision(e.target.value)} required maxLength={2000} />
          <textarea className="textarea" aria-label="Why" placeholder="Why (optional)" value={rationale} onChange={(e) => setRationale(e.target.value)} maxLength={4000} />
          <Failure error={error} />
          <div className="row"><button className="btn primary" disabled={busy || !decision.trim()}>Record</button><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button></div>
        </form>
      ) : null}
      {v.decisions.map((d: any, i: number) => (
        <div key={d.id} className={`decision panel ${i > 0 ? "superseded" : ""}`}>
          <blockquote>{d.decision}</blockquote>
          {d.rationale ? <p className="small muted">{d.rationale}</p> : null}
          <span className="tiny muted">{members.get(d.decidedBy.id)?.name ?? d.decidedBy.name ?? d.decidedBy.id} · {ago(d.decidedAt)}{i > 0 ? " · superseded" : ""}</span>
        </div>
      ))}
    </section>
  );
}

function Discussion({ v, members, me, canDiscuss, canModerate }: { v: any; members: Map<string, { name: string }>; me?: string; canDiscuss: boolean; canModerate: boolean }) {
  const comment = useMutation(api.discussion.comment);
  const remove = useMutation(api.discussion.deleteComment);
  const [body, setBody] = useState("");
  const { busy, error, run } = useRun();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [v.comments.length]);
  return (
    <section className="stack tight">
      <h3>Discussion</h3>
      {v.comments.map((c: any) => (
        <div key={c.id} className="msg">
          <div className="spread tiny"><span className="row"><Avatar name={members.get(c.author.id)?.name ?? c.author.name ?? c.author.id} size={20} /><strong>{members.get(c.author.id)?.name ?? c.author.name ?? c.author.id}</strong><span className="muted">{ago(c.createdAt)}{c.editedAt ? " · edited" : ""}</span></span>
            {c.author.id === me || canModerate ? <button className="btn ghost small" onClick={() => void run(() => remove({ id: c.id }))}>Delete</button> : null}</div>
          <p className="small" style={{ whiteSpace: "pre-wrap" }}>{c.body}</p>
          <Reactions subject={c.id} reactions={v.reactions} me={me} canReact={canDiscuss} compact />
        </div>
      ))}
      {!v.comments.length ? <p className="small muted">No comments yet.</p> : null}
      <div ref={end} />
      {canDiscuss ? (
        <form className="row" onSubmit={(e) => { e.preventDefault(); const text = body.trim(); if (text) void run(async () => { await comment({ featureId: v.feature.id, body: text }); setBody(""); }); }}>
          <label className="sr" htmlFor="comment">Comment</label>
          <textarea id="comment" className="textarea grow" style={{ minHeight: 44 }} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Add to the discussion" maxLength={4000} />
          <button className="btn primary" disabled={busy || !body.trim()}>Send</button>
        </form>
      ) : null}
      <Failure error={error} />
    </section>
  );
}
