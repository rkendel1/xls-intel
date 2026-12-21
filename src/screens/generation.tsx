import { useState } from "react";
import { useAction, useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Badge, Empty, Fact, Failure, Mono, ago, short, useRun, when } from "../ui";
import { go } from "../App";

function Steps({ g }: { g: any }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <table className="t">
      <thead><tr><th>Step</th><th>Result</th><th>Time</th><th /></tr></thead>
      <tbody>{g.steps.map((s: any, i: number) => (
        <tr key={i}><td><strong>{s.step}</strong><div className="tiny muted"><Mono>{s.command}</Mono></div>{open === i ? <pre>{s.tail}</pre> : null}</td>
          <td>{s.exitCode === 0 ? <Badge value="verified" label="ok" /> : <Badge value="difference" label={`exit ${s.exitCode}`} />}</td><td className="small">{(s.ms / 1000).toFixed(1)} s</td>
          <td><button className="btn ghost small" onClick={() => setOpen(open === i ? null : i)}>{open === i ? "Hide" : "Output"}</button></td></tr>
      ))}</tbody>
    </table>
  );
}

export function GenerationCard({ g }: { g: any }) {
  const [files, setFiles] = useState(false);
  return (
    <div className="panel panel-pad stack">
      <div className="spread"><h2>Version {g.specVersion} · {g.appName}</h2><Badge value={g.status} /></div>
      <div className="facts">
        <Fact label="Requested">{when(g.requestedAt)} by {g.requestedBy.name ?? g.requestedBy.id}</Fact>
        <Fact label="Specification"><Mono>{short(g.specDigest, 16)}</Mono></Fact>
        {g.sourceDigest ? <Fact label="Generated source"><Mono>{short(g.sourceDigest, 16)}</Mono></Fact> : null}
        {g.artifact ? <Fact label="Artifact module (SHA-256)"><Mono>{short(g.artifact.moduleSha256, 16)}</Mono></Fact> : null}
        {g.tests ? <Fact label="Behaviour tests on the artifact">{g.tests.passed} passed · {g.tests.failed} failed</Fact> : null}
        {g.finishedAt ? <Fact label="Finished">{ago(g.finishedAt)}</Fact> : null}
      </div>
      {g.error ? <div className="error">{g.error}</div> : null}
      {g.tests ? <ul className="small">{g.tests.names.map((n: string) => <li key={n}>{n}</li>)}</ul> : null}
      {g.steps.length ? <Steps g={g} /> : null}
      {g.files ? <div><button className="btn ghost small" onClick={() => setFiles(!files)}>{files ? "Hide" : "Show"} the {g.files.length} generated files</button>
        {files ? <table className="t"><tbody>{g.files.map((f: any) => <tr key={f.path}><td><Mono>{f.path}</Mono></td><td><Mono>{short(f.sha256, 16)}</Mono></td></tr>)}</tbody></table> : null}</div> : null}
    </div>
  );
}

export function Generation({ projectId, v }: { projectId: string; v: any }) {
  const auth = useAuth();
  const versions = useQueryState(api.specs.versions, { projectId });
  const request = useMutation(api.generations.request);
  const runIt = useAction(api.generations.run);
  const { busy, error, run } = useRun();
  const [result, setResult] = useState<any>(null);
  const approved = ((versions.data as any[]) ?? []).filter((x) => x.status === "approved");
  const latest = approved.sort((a, b) => b.version - a.version)[0];
  const live = v.deployments.find((d: any) => d.status === "running");
  const current = live && latest && live.specVersion === latest.version;
  const busyGen = v.generations.find((g: any) => !["live", "rejected", "failed"].includes(g.status));
  return (
    <div className="section">
      <div className="panel panel-pad stack">
        <h2>Generate, build, test, deploy, verify</h2>
        <p className="small muted">The application is generated from the approved specification only. It is built into an AppBoundry artifact, its behaviour tests run against that artifact, it starts on AppBoundry in production, the workbook's records are migrated through its own functions, and the running application is checked against the workbook. If verification finds a difference it is stopped, not deployed.{live ? " A running version is upgraded only after the new one passes on a copy of its live data." : ""}</p>
        {!latest ? <Empty title="No approved version" action={<button className="btn" onClick={() => go(projectId, "approval")}>Go to approval</button>} /> : (
          <div className="row">
            <button className="btn primary" disabled={busy || !!busyGen || !!current || !auth.can("si.deploy")} onClick={() => run(async () => {
              setResult(null);
              const id = (await request({ projectId, specVersion: latest.version })) as string;
              setResult(await runIt.run({ generationId: id }));
            })}>{busy ? "Working… (about a minute)" : current ? `Version ${latest.version} is running` : `${live ? "Upgrade to" : "Generate"} version ${latest.version}`}</button>
            {!auth.can("si.deploy") ? <span className="small muted">Only an owner or admin can deploy.</span> : null}
          </div>
        )}
        <Failure error={error} />
        {result?.status === "live" ? (
          <div className="stack">
            <div><Badge value="live" /> Running at <a href={result.url} target="_blank" rel="noreferrer">{result.url}</a> — {result.summary.verified} values verified, {result.summary.difference} differences.</div>
            <div className="small">Your owner session for the application (shown once, not stored here; paste it on the application's sign-in page):</div>
            <div className="secret mono">{result.ownerSession}</div>
            <div><button className="btn" onClick={() => go(projectId, "deployment")}>See the verification →</button></div>
          </div>
        ) : result ? <div className="error">Not deployed: {result.reason}{result.critical ? ` — ${result.critical.slice(0, 5).join(" · ")}` : ""}</div> : null}
      </div>
      {v.generations.map((g: any) => <GenerationCard key={g.id} g={g} />)}
    </div>
  );
}
