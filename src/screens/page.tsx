import { useEffect, useRef, useState } from "react";
import { useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { SiteView, type SiteData } from "../site";
import { ago, Failure, Loading, STATUS, useMembers, useRun, useTick } from "../ui";

type Field = "headline" | "subheadline" | "about" | "ctaLabel" | "ctaUrl" | "accent";

/**
 * The public page editor. Every change is saved to FeltDB as you type; the preview beside it is not the form's
 * state but the saved draft, read back through a live query: what anyone on the team sees, at once.
 */
export function PublicPage() {
  useTick();
  const auth = useAuth();
  const members = useMembers();
  const draft = useQueryState(api.site.draft, {});
  const publish = useMutation(api.site.publish);
  const unpublish = useMutation(api.site.unpublish);
  const action = useRun();
  const d = draft.data as (SiteData & { slug: string; live: boolean; publishedAt: number | null; unpublishedChanges: boolean; updatedAt: number; updatedBy: { id: string; name?: string } }) | undefined;
  const canEdit = auth.can("product.manage");
  if (draft.error) return <Failure error={draft.error} />;
  if (!d) return <Loading label="Opening the page" />;
  const url = `${location.origin}/p/${d.slug}`;
  return (
    <div className="stack loose">
      <div className="page-head">
        <div>
          <div className="eyebrow">Public page</div>
          <h1>What the world sees</h1>
          <p className="small muted" style={{ marginTop: 6 }}>
            {d.live ? <>Live at <a href={url} target="_blank" rel="noreferrer">/p/{d.slug}</a>{d.publishedAt ? ` · published ${ago(d.publishedAt)}` : ""}</> : "Not published yet: only your team can see this draft."}
            {d.unpublishedChanges && d.live ? " · unpublished changes" : ""}
          </p>
        </div>
        {canEdit ? (
          <div className="row">
            {d.live ? <button className="btn" disabled={action.busy} onClick={() => void action.run(() => unpublish({}))}>Unpublish</button> : null}
            <button className="btn primary" disabled={action.busy || (d.live && !d.unpublishedChanges)} onClick={() => void action.run(() => publish({}))}>{d.live ? (d.unpublishedChanges ? "Publish changes" : "Published") : "Publish"}</button>
          </div>
        ) : null}
      </div>
      <Failure error={action.error} />
      <div className="editor">
        {canEdit ? <Editor d={d} /> : <p className="small muted">Owners and admins edit the public page.</p>}
        <section className="preview" aria-label="Live preview">
          <div className="preview-bar"><span className="live">Live preview</span><span className="tiny muted">Saved {ago(d.updatedAt)} by {members.get(d.updatedBy.id)?.name ?? d.updatedBy.name ?? d.updatedBy.id}</span></div>
          <div className="preview-frame"><SiteView site={d} /></div>
        </section>
      </div>
      {canEdit ? <Releases /> : null}
    </div>
  );
}

function Editor({ d }: { d: SiteData & { slug: string } }) {
  const edit = useMutation(api.site.edit);
  const setSlug = useMutation(api.site.setSlug);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<unknown>(null);
  const save = async (patch: Record<string, unknown>) => {
    setSaving("saving");
    try { await edit(patch); setError(null); setSaving("saved"); } catch (e) { setError(e); setSaving("idle"); }
  };
  return (
    <form className="panel panel-pad stack" onSubmit={(e) => e.preventDefault()} aria-label="Page editor">
      <div className="spread"><h2>Content</h2><span className="tiny muted" aria-live="polite">{saving === "saving" ? "Saving…" : saving === "saved" ? "Saved to FeltDB" : ""}</span></div>
      <Text field="headline" label="Headline" value={d.page.headline} save={save} max={120} />
      <Text field="subheadline" label="Subheadline" value={d.page.subheadline} save={save} max={300} multiline />
      <Text field="about" label="About" value={d.page.about} save={save} max={6000} multiline />
      <div className="grid-fields">
        <Text field="ctaLabel" label="Button" value={d.page.ctaLabel} save={save} max={40} />
        <Text field="ctaUrl" label="Button link (https://)" value={d.page.ctaUrl} save={save} max={500} />
      </div>
      <div className="grid-fields">
        <div className="field"><label htmlFor="p-accent">Accent color</label><input id="p-accent" type="color" className="input" style={{ height: 40, padding: 4 }} value={d.page.accent} onChange={(e) => void save({ accent: e.target.value })} /></div>
        <SlugField slug={d.slug} save={(slug) => setSlug({ slug })} />
      </div>
      <label className="row small"><input type="checkbox" checked={d.page.showRoadmap} onChange={(e) => void save({ showRoadmap: e.target.checked })} /> Show the public roadmap</label>
      <label className="row small"><input type="checkbox" checked={d.page.showChangelog} onChange={(e) => void save({ showChangelog: e.target.checked })} /> Show the changelog</label>
      <p className="tiny muted">Features appear on the roadmap when you mark them public (open a feature on the Roadmap). Their discussion never does.</p>
      <Failure error={error} />
    </form>
  );
}

/** A field saved as you type (after a short pause); it follows the saved value when someone else changes it. */
function Text({ field, label, value, save, max, multiline }: { field: Field; label: string; value: string; save(p: Record<string, unknown>): Promise<void>; max: number; multiline?: boolean }) {
  const [text, setText] = useState(value);
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { if (!focused.current) setText(value); }, [value]);
  const change = (next: string) => {
    setText(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save({ [field]: next }), 350);
  };
  const props = { id: `p-${field}`, value: text, maxLength: max, onFocus: () => (focused.current = true), onBlur: () => { focused.current = false; }, onChange: (e: { target: { value: string } }) => change(e.target.value) };
  return <div className="field"><label htmlFor={`p-${field}`}>{label}</label>{multiline ? <textarea className="textarea" {...props} /> : <input className="input" {...props} />}</div>;
}

function SlugField({ slug, save }: { slug: string; save(slug: string): Promise<unknown> }) {
  const [value, setValue] = useState(slug);
  const { busy, error, run } = useRun();
  useEffect(() => setValue(slug), [slug]);
  return (
    <div className="field">
      <label htmlFor="p-slug">Address</label>
      <div className="row"><span className="small muted">/p/</span><input id="p-slug" className="input" value={value} onChange={(e) => setValue(e.target.value)} maxLength={40} /><button type="button" className="btn small" disabled={busy || value === slug} onClick={() => void run(() => save(value))}>Save</button></div>
      <Failure error={error} />
    </div>
  );
}

/** Ship features: pick what is done, name the release; the changelog and the roadmap update together. */
function Releases() {
  const list = useQueryState(api.features.list, {});
  const releases = useQueryState(api.site.releaseList, {});
  const release = useMutation(api.site.release);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const { busy, error, run } = useRun();
  const ready = ((list.data as any[]) ?? []).filter((f) => f.status !== "released");
  return (
    <section className="panel">
      <div className="panel-head"><h2>Releases</h2><span className="tiny muted">{((releases.data as any[]) ?? []).length} shipped</span></div>
      <form className="panel-pad stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { await release({ title: title.trim(), notes: notes.trim(), featureIds: picked }); setTitle(""); setNotes(""); setPicked([]); }); }}>
        <div className="field"><label htmlFor="r-title">Release name</label><input id="r-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="March release" maxLength={140} /></div>
        <div className="field"><label htmlFor="r-notes">Notes</label><textarea id="r-notes" className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={6000} placeholder="What changed for customers" /></div>
        <fieldset className="stack tight" style={{ border: 0, padding: 0 }}>
          <legend className="small" style={{ fontWeight: 600, marginBottom: 6 }}>Features in this release</legend>
          {ready.map((f) => (
            <label key={f.id} className="row small"><input type="checkbox" checked={picked.includes(f.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, f.id] : picked.filter((x) => x !== f.id))} />{f.title}<span className="tiny muted">{STATUS[f.status]?.label}{f.public ? " · public" : ""}</span></label>
          ))}
          {!ready.length ? <p className="small muted">Everything is released.</p> : null}
        </fieldset>
        <Failure error={error} />
        <div><button className="btn primary" disabled={busy || !title.trim() || !picked.length}>Ship release</button></div>
      </form>
    </section>
  );
}
