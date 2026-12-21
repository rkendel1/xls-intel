import { useState } from "react";
import { useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Badge, Fact, Failure, Loading, Mono, useRun, when } from "../ui";
import { go } from "../App";

export function Approval({ projectId }: { projectId: string; v: any }) {
  const auth = useAuth();
  const spec = useQueryState(api.specs.get, { projectId });
  const versions = useQueryState(api.specs.versions, { projectId });
  const approve = useMutation(api.approvals.approve);
  const [accept, setAccept] = useState(false);
  const [statement, setStatement] = useState("");
  const { busy, error, run } = useRun();
  if (spec.error) return <Failure error={spec.error} />;
  if (spec.data === undefined) return <Loading />;
  const { record, spec: s, approval } = spec.data as any;
  const assumed = s.assumptions.filter((a: any) => a.by === "assumption");
  const canApprove = auth.can("si.approve");
  return (
    <div className="section">
      <div className="panel panel-pad stack">
        <div className="spread"><h2>Version {record.version} of {s.app.title}</h2><Badge value={record.status} /></div>
        <div className="facts">
          <Fact label="Specification digest (SHA-256)"><Mono>{record.digest}</Mono></Fact>
          <Fact label="Written">{when(record.createdAt)} by {record.createdBy.name ?? record.createdBy.id}</Fact>
          <Fact label="Source workbook"><span>{s.source.workbook} <Mono>{s.source.sha256.slice(0, 12)}</Mono></span></Fact>
        </div>
        {record.material.length ? <div className="small"><strong>What changed from the previous version</strong><ul>{record.material.map((m: string) => <li key={m}>{m}</li>)}</ul></div> : null}
      </div>
      <div className="grid-2">
        <div className="panel panel-pad stack"><h2>Decided by your answers</h2>
          {s.assumptions.filter((a: any) => a.by === "answer").map((a: any) => <div key={a.unknown} className="small"><strong>{a.question}</strong><div>{a.resolution}</div></div>)}
          {!s.assumptions.some((a: any) => a.by === "answer") ? <span className="small muted">None yet.</span> : null}</div>
        <div className="panel panel-pad stack"><h2>Assumptions you would accept</h2>
          {assumed.map((a: any) => <div key={a.unknown} className="small"><strong>{a.question}</strong><div>Assumed: {a.resolution}</div></div>)}
          {!assumed.length ? <span className="small muted">None: every material question is answered.</span> : null}</div>
      </div>
      {s.unresolved.length ? <div className="panel panel-pad stack"><h2>Known exceptions (recorded with the approval)</h2><ul className="small">{s.unresolved.map((u: any) => <li key={u.unknown}><Badge value={u.impact} /> {u.question}</li>)}</ul></div> : null}
      {approval ? (
        <div className="panel panel-pad stack">
          <h2>Approved</h2>
          <div className="facts">
            <Fact label="Version">{approval.specVersion}</Fact>
            <Fact label="Digest"><Mono>{approval.specDigest}</Mono></Fact>
            <Fact label="Approved by">{approval.approvedBy.name ?? approval.approvedBy.id} ({approval.approvedBy.id})</Fact>
            <Fact label="At">{when(approval.approvedAt)}</Fact>
          </div>
          <blockquote className="small">“{approval.statement}”</blockquote>
          <div className="small muted">{approval.assumptions.filter((a: any) => a.by === "assumption").length} assumption(s) and {approval.exceptions.length} exception(s) accepted with it.</div>
          <div><button className="btn primary" onClick={() => go(projectId, "generation")}>Generate the application →</button></div>
        </div>
      ) : (
        <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void run(() => approve({ projectId, specVersion: record.version, specDigest: record.digest, acceptAssumptions: accept, statement: statement.trim() || undefined })); }}>
          <h2>Approve this exact version</h2>
          {record.blocking.length ? <div className="error">Not yet: answer {record.blocking.join(" · ")}</div> : null}
          {!canApprove ? <div className="small muted">Only an owner or admin of the organization can approve. You can review, answer and request changes.</div> : null}
          {assumed.length ? <label className="row small"><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} /> I accept the {assumed.length} assumption(s) above.</label> : null}
          <div className="field"><label htmlFor="st">Statement (optional)</label><textarea id="st" className="textarea" value={statement} onChange={(e) => setStatement(e.target.value)} placeholder={`I approve version ${record.version} of the ${s.app.title} specification, including its assumptions.`} maxLength={2000} /></div>
          <Failure error={error} />
          <div><button className="btn primary" disabled={busy || !canApprove || record.blocking.length > 0 || (assumed.length > 0 && !accept)}>Approve version {record.version}</button></div>
          <div className="tiny muted">Approval is for this digest only. Any later change makes a new version that needs its own approval.</div>
        </form>
      )}
      <div className="panel"><div className="panel-head"><h2>All versions</h2></div>
        <table className="t"><thead><tr><th>Version</th><th>Status</th><th>Digest</th><th>Written</th><th>Changes</th></tr></thead>
          <tbody>{((versions.data as any[]) ?? []).map((x) => <tr key={x.version}><td>{x.version}</td><td><Badge value={x.status} /></td><td><Mono>{x.digest.slice(0, 16)}</Mono></td><td className="small">{when(x.createdAt)}</td><td className="small">{x.material.join("; ")}</td></tr>)}</tbody></table></div>
    </div>
  );
}
