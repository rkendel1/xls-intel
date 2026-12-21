import { useState } from "react";
import { useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Badge, Fact, Failure, Hero, Loading, More, Mono, useRun, when } from "../ui";
import { go } from "../App";

/** What this version adds or changes compared with the one before it, in the words SI wrote when it applied the change. */
function SinceLast({ projectId, version, spec }: { projectId: string; version: number; spec: any }) {
  const prev = useQueryState(api.specs.get, { projectId, version: version - 1 });
  if (version < 2 || !prev.data) return null;
  const p = (prev.data as any).spec;
  const items = [...spec.added.filter((x: string) => !p.added.includes(x)), ...spec.changes.filter((x: string) => !p.changes.includes(x)), ...(spec.app.title !== p.app.title ? [`Renamed to ${spec.app.title}`] : [])];
  if (!items.length) return null;
  return <div className="stack"><strong>What changes in version {version}</strong><ul className="ticks">{items.map((x: string) => <li key={x}>{x}</li>)}</ul><div className="small muted">Everything else stays as approved in version {version - 1}, including your data.</div></div>;
}

export function Approval({ projectId }: { projectId: string; v: any }) {
  const auth = useAuth();
  const spec = useQueryState(api.specs.get, { projectId });
  const versions = useQueryState(api.specs.versions, { projectId });
  const interview = useQueryState(api.interview.get, { projectId });
  const approve = useMutation(api.approvals.approve);
  const [accept, setAccept] = useState(false);
  const [statement, setStatement] = useState("");
  const { busy, error, run } = useRun();
  if (spec.error) return <Failure error={spec.error} />;
  if (spec.data === undefined) return <Loading />;
  const { record, spec: s, approval } = spec.data as any;
  const assumed = s.assumptions.filter((a: any) => a.by === "assumption");
  const answered = s.assumptions.filter((a: any) => a.by === "answer");
  const canApprove = auth.can("si.approve");
  const blocked = record.blocking.length > 0;
  // What blocks approval, in the owner's words where a decision covers it.
  const stops = ((interview.data as any)?.decisions ?? []).filter((d: any) => d.level === "blocks" && d.standing.state !== "decided");

  return (
    <div className="section">
      {approval ? (
        <Hero eyebrow="Approved" title={<>✓ {s.app.title} is approved</>}
          action={<button className="btn primary" onClick={() => go(projectId, "generation")}>Build and launch it →</button>}>
          <p>Approved by {approval.approvedBy.name ?? approval.approvedBy.id} on {when(approval.approvedAt)}. We'll build exactly this — nothing more.</p>
        </Hero>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void run(() => approve({ projectId, specVersion: record.version, specDigest: record.digest, acceptAssumptions: accept, statement: statement.trim() || undefined })); }}>
          <Hero eyebrow={record.version > 1 ? `Version ${record.version}` : "Your approval"} title={record.version > 1 ? `Approve the changes to ${s.app.title}` : `Approve ${s.app.title}`}
            action={<button className="btn primary" disabled={busy || !canApprove || blocked || (assumed.length > 0 && !accept)}>{busy ? "Approving…" : "Approve"}</button>}>
            <p>Once you approve, we build the app, check it against your spreadsheet, and launch it. Nothing is built that you haven't approved.</p>
            <SinceLast projectId={projectId} version={record.version} spec={s} />
            {blocked ? <div className="error">{stops.length ? <>{stops[0].standing.state === "held" ? "On hold, as you chose: " : "First decide: "}{stops[0].ask}{stops.length > 1 ? ` (and ${stops.length - 1} more)` : ""}</> : <>First answer: {record.blocking[0]}</>} <button type="button" className="btn small" onClick={() => go(projectId, "understanding")}>Answer</button></div> : null}
            {assumed.length ? (
              <label className="row" style={{ marginTop: 10 }}><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
                <span>I'm fine with the {assumed.length} sensible default{assumed.length === 1 ? "" : "s"} used where the spreadsheet didn't say.</span></label>
            ) : null}
            {!canApprove ? <div className="small muted">An owner or admin of your organization approves.</div> : null}
            <Failure error={error} />
          </Hero>
        </form>
      )}

      {assumed.length || answered.length || s.unresolved.length ? (
        <More summary={`Review the defaults and your answers (${assumed.length + answered.length})`}>
          {assumed.map((a: any) => <div key={a.unknown} className="small"><strong>{a.question}</strong><div className="muted">Default: {a.resolution}</div></div>)}
          {answered.map((a: any) => <div key={a.unknown} className="small"><strong>{a.question}</strong><div className="muted">Your answer: {a.resolution}</div></div>)}
          {s.unresolved.length ? <div className="small"><strong>Left as they are:</strong><ul>{s.unresolved.map((u: any) => <li key={u.unknown}>{u.question}</li>)}</ul></div> : null}
          {!approval ? <div className="field"><label htmlFor="st">Add a note to your approval (optional)</label><textarea id="st" className="textarea" value={statement} onChange={(e) => setStatement(e.target.value)} maxLength={2000} /></div> : null}
        </More>
      ) : null}

      <More summary="Approval record and version history">
        <div className="facts">
          <Fact label="Version">{record.version}</Fact>
          <Fact label="Specification fingerprint (SHA-256)"><Mono>{record.digest}</Mono></Fact>
          <Fact label="Written">{when(record.createdAt)}</Fact>
          <Fact label="From workbook"><span>{s.source.workbook} <Mono>{s.source.sha256.slice(0, 12)}</Mono></span></Fact>
          {approval ? <Fact label="Approved by">{approval.approvedBy.name ?? approval.approvedBy.id} ({approval.approvedBy.id})</Fact> : null}
          {approval ? <Fact label="Accepted with it">{approval.assumptions.filter((a: any) => a.by === "assumption").length} default(s), {approval.exceptions.length} exception(s)</Fact> : null}
        </div>
        {approval ? <blockquote className="small">“{approval.statement}”</blockquote> : null}
        <div className="small muted">An approval covers this exact version only; any later change needs a new approval.</div>
        <table className="t"><thead><tr><th>Version</th><th>Status</th><th>Fingerprint</th><th>Written</th><th>Changes</th></tr></thead>
          <tbody>{((versions.data as any[]) ?? []).map((x) => <tr key={x.version}><td>{x.version}</td><td><Badge value={x.status} /></td><td><Mono>{x.digest.slice(0, 16)}</Mono></td><td className="small">{when(x.createdAt)}</td><td className="small">{x.material.join("; ")}</td></tr>)}</tbody></table>
      </More>
    </div>
  );
}
