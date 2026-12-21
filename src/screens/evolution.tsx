import { useState } from "react";
import { useAction, useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Failure, Loading, More, ago, useRun } from "../ui";
import { go } from "../App";

const TYPES = ["string", "number", "integer", "currency", "percent", "date", "boolean", "enum"] as const;

function ChangeRequest({ projectId }: { projectId: string }) {
  const spec = useQueryState(api.specs.get, { projectId });
  const requestChange = useMutation(api.specs.requestChange);
  const [kind, setKind] = useState("addField");
  const [entity, setEntity] = useState("");
  const [label, setLabel] = useState("");
  const [type, setType] = useState<(typeof TYPES)[number]>("string");
  const [options, setOptions] = useState("");
  const [param, setParam] = useState("");
  const [value, setValue] = useState("");
  const [state, setState] = useState("");
  const [after, setAfter] = useState("");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const { busy, error, run } = useRun();
  if (spec.data === undefined) return <Loading />;
  if (!spec.data) return null;
  const s = (spec.data as any).spec;
  const ent = entity || s.entities[0]?.name;
  const wf = s.workflows.find((w: any) => w.entity === ent);
  const op = (): any => {
    if (kind === "addField") return { op: "addField", entity: ent, field: { name: label.trim().replace(/[^A-Za-z0-9]+(.)?/g, (_m: string, c?: string) => (c ? c.toUpperCase() : "")).replace(/^./, (c) => c.toLowerCase()), label: label.trim(), type, ...(type === "enum" ? { enum: options.split(",").map((x) => x.trim()).filter(Boolean) } : {}) } };
    if (kind === "setParameter") { const p = s.parameters.find((x: any) => x.name === (param || s.parameters[0]?.name)); return { op: "setParameter", name: p.name, value: typeof p.value === "number" ? Number(value) : value }; }
    if (kind === "addState") return { op: "addState", entity: ent, state: state.trim(), ...(after ? { after } : {}) };
    return { op: "renameApp", title: title.trim() };
  };
  return (
    <form className="hero stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { await requestChange({ projectId, ops: [op()], note: note.trim() }); setLabel(""); setValue(""); setState(""); setTitle(""); setNote(""); go(projectId, "approval"); }); }}>
      <div className="eyebrow">Evolve</div>
      <h2 className="hero-title">Change your app anytime</h2>
      <p className="hero-body">Tell us what to change. You approve it, and we update your running app once the new version passes every check, with your data intact.</p>
      <div className="row" style={{ flexWrap: "wrap" }}>
        {[["addField", "Add a field"], ["setParameter", "Change a setting"], ["addState", "Add a status"], ["renameApp", "Rename"]].map(([k, l]) => <button type="button" key={k} className={`btn small ${kind === k ? "primary" : ""}`} onClick={() => setKind(k)}>{l}</button>)}
      </div>
      {kind === "addField" || kind === "addState" ? <label className="field"><span>Record</span><select className="select" value={ent} onChange={(e) => setEntity(e.target.value)}>{s.entities.map((e: any) => <option key={e.name} value={e.name}>{e.label}</option>)}</select></label> : null}
      {kind === "addField" ? <div className="grid-2">
        <label className="field"><span>Field name</span><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="PO number" required maxLength={80} /></label>
        <label className="field"><span>Type</span><select className="select" value={type} onChange={(e) => setType(e.target.value as any)}>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
        {type === "enum" ? <label className="field"><span>Choices (comma separated)</span><input className="input" value={options} onChange={(e) => setOptions(e.target.value)} /></label> : null}
      </div> : null}
      {kind === "setParameter" ? (s.parameters.length ? <div className="grid-2">
        <label className="field"><span>Setting</span><select className="select" value={param || s.parameters[0].name} onChange={(e) => setParam(e.target.value)}>{s.parameters.map((p: any) => <option key={p.name} value={p.name}>{p.label} (now {String(p.value)})</option>)}</select></label>
        <label className="field"><span>New value</span><input className="input" value={value} onChange={(e) => setValue(e.target.value)} required /></label>
      </div> : <div className="small muted">This workbook has no settings.</div>) : null}
      {kind === "addState" ? (wf ? <div className="grid-2">
        <label className="field"><span>New status</span><input className="input" value={state} onChange={(e) => setState(e.target.value)} required maxLength={60} /></label>
        <label className="field"><span>After</span><select className="select" value={after} onChange={(e) => setAfter(e.target.value)}><option value="">at the end</option>{wf.states.map((x: string) => <option key={x}>{x}</option>)}</select></label>
      </div> : <div className="small muted">This record has no status workflow.</div>) : null}
      {kind === "renameApp" ? <label className="field"><span>New name</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} /></label> : null}
      <label className="field"><span>Why (optional)</span><textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></label>
      <Failure error={error} />
      <div><button className="btn primary" disabled={busy}>Continue to approval →</button></div>
    </form>
  );
}

function History({ projectId }: { projectId: string }) {
  const h = useQueryState(api.projects.history, { id: projectId });
  if (h.data === undefined) return <Loading />;
  const events = ((h.data as any).events ?? h.data) as any[];
  return (
    <div className="panel">
      <table className="t"><tbody>{[...events].reverse().map((e) => <tr key={e.id}><td className="small">{ago(e.at)}</td><td><strong>{e.type}</strong></td><td className="small">{e.actor}</td><td className="small muted">{JSON.stringify(e.data ?? {}).slice(0, 200)}</td></tr>)}</tbody></table></div>
  );
}

export function Evolution({ projectId, v }: { projectId: string; v: any }) {
  const auth = useAuth();
  const fork = useMutation(api.projects.fork);
  const destroy = useAction(api.projects.destroy);
  const [forkName, setForkName] = useState(`${v.project.name} (fork)`);
  const [confirmName, setConfirmName] = useState("");
  const { busy, error, run } = useRun();
  return (
    <div className="section">
      {v.spec ? <ChangeRequest projectId={projectId} /> : null}
      <More summary="Start a variation of this app (fork)">
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => go((await fork({ id: projectId, name: forkName.trim() })) as string, "process")); }}>
          <p className="small muted">A separate project that starts from this one's understanding and decisions, with its own app. Useful for another team, region or variant.</p>
          <input className="input" value={forkName} onChange={(e) => setForkName(e.target.value)} maxLength={120} aria-label="Name of the new project" />
          <div><button className="btn" disabled={busy || !v.project.approvedSpec}>{v.project.approvedSpec ? "Create the variation" : "Approve this app first"}</button></div>
        </form>
      </More>
      <More summary="History of this project">
        <History projectId={projectId} />
      </More>
      <More summary="Delete this project">
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { await destroy.run({ id: projectId, confirm: confirmName }); go(null); }); }}>
          <p className="small muted">Deletes the uploaded spreadsheet, everything we worked out from it, every version and approval, and the app's files on our side. Stop a running app first.</p>
          <input className="input" placeholder={`Type “${v.project.name}” to confirm`} value={confirmName} onChange={(e) => setConfirmName(e.target.value)} aria-label="Confirm the project name" />
          <div><button className="btn" disabled={busy || confirmName !== v.project.name || !auth.can("si.delete")}>Delete everything</button></div>
        </form>
      </More>
      <Failure error={error} />
    </div>
  );
}
