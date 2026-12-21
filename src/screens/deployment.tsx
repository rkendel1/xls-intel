import { useState } from "react";
import { useAction, useAuth } from "@feltdb/feltkit/react";
import { Badge, Empty, Fact, Failure, Mono, ago, short, useRun, when } from "../ui";
import { api } from "../../feltkit/_generated/api";

const STATUSES = ["verified", "partial", "unverified", "difference", "approved-change"] as const;
const MEANS: Record<string, string> = {
  verified: "the running application gives the workbook's value",
  partial: "checked in part (for example a value that depends on today's date)",
  unverified: "not checked automatically",
  difference: "the application differs from the workbook",
  "approved-change": "differs because you approved it (an override, an accepted proposal, a change request)",
};

const cut = (x: unknown) => { if (x === undefined) return ""; const t = JSON.stringify(x); return t.length > 60 ? `${t.slice(0, 60)}…` : t; };

function Verification({ rep }: { rep: any }) {
  const [filter, setFilter] = useState<string>("difference");
  const items = rep.items.filter((i: any) => filter === "all" || i.status === filter);
  return (
    <div className="stack">
      <div className="row" style={{ flexWrap: "wrap" }}>
        {STATUSES.map((s) => <button key={s} className={`btn small ${filter === s ? "primary" : ""}`} onClick={() => setFilter(s)} title={MEANS[s]}>{s} {rep.summary[s] ?? 0}</button>)}
        <button className={`btn small ${filter === "all" ? "primary" : ""}`} onClick={() => setFilter("all")}>all {rep.items.length}</button>
      </div>
      <div className="small muted">{MEANS[filter] ?? "every check"}</div>
      {rep.critical.length ? <div className="error"><strong>Critical:</strong><ul>{rep.critical.slice(0, 20).map((c: string) => <li key={c}>{c}</li>)}</ul></div> : null}
      {items.length ? (
        <table className="t"><thead><tr><th>Kind</th><th>What</th><th>Status</th><th>Workbook</th><th>Application</th><th>Note</th></tr></thead>
          <tbody>{items.slice(0, 400).map((i: any, k: number) => <tr key={k}><td className="small">{i.kind}</td><td className="small" style={{ minWidth: 260 }}>{i.subject}{i.ref ? <div className="tiny muted">{i.ref}</div> : null}</td><td><Badge value={i.status} /></td>
            <td className="small">{cut(i.expected)}</td><td className="small">{cut(i.actual)}</td><td className="small muted">{i.note}</td></tr>)}</tbody></table>
      ) : <span className="small muted">None.</span>}
    </div>
  );
}

function DeploymentCard({ d }: { d: any }) {
  const auth = useAuth();
  const check = useAction(api.generations.check);
  const stop = useAction(api.generations.stopDeployment);
  const open = useAction(api.generations.openSession);
  const { busy, error, run } = useRun();
  const [session, setSession] = useState<string | null>(null);
  const [checked, setChecked] = useState<any>(null);
  const rt = d.runtime ?? {};
  return (
    <div className="panel panel-pad stack">
      <div className="spread"><h2>{d.appName} · version {d.specVersion}</h2><Badge value={d.status} /></div>
      <div className="facts">
        <Fact label="Address">{d.status === "running" ? <a href={d.url} target="_blank" rel="noreferrer">{d.url}</a> : d.url}</Fact>
        <Fact label="Runs on">{d.host}</Fact>
        <Fact label="Environment (reported by AppBoundry)">{rt.state?.environment ?? d.environment}</Fact>
        <Fact label="Development sign-in">{rt.identity ? (rt.identity.devSignIn ? "on" : "off") : "?"}</Fact>
        <Fact label="Running module (SHA-256)"><Mono>{short(rt.artifact?.moduleSha256, 16)}</Mono></Fact>
        <Fact label="Data store">FeltDB {rt.state?.feltdb ?? ""} ({rt.state?.backend?.kind ?? "?"})</Fact>
        <Fact label="Process">{d.pid}</Fact>
        <Fact label="Started">{when(d.startedAt)}</Fact>
        {d.migration ? <Fact label="Migrated">{d.migration.map((m: any) => `${m.entity}: ${m.added} new, ${m.skipped} already there`).join(" · ")}</Fact> : null}
        {d.lastCheck ? <Fact label="Last check">{d.lastCheck.answered ? "answering" : "not answering"} · {ago(d.lastCheck.at)}</Fact> : null}
      </div>
      {checked ? <div className="small">{checked.alive ? "Process alive" : "Process gone"}; {checked.answered ? "it answered: " : "no answer: "}{checked.detail}</div> : null}
      {d.status === "running" ? (
        <div className="row">
          <button className="btn" disabled={busy} onClick={() => run(async () => setChecked(await check.run({ deploymentId: d.id })))}>Check it now</button>
          {auth.can("si.deploy") ? <button className="btn" disabled={busy} onClick={() => run(async () => setSession(((await open.run({ deploymentId: d.id })) as any).token))}>Get a session to open it</button> : null}
          {auth.can("si.deploy") ? <button className="btn ghost" disabled={busy} onClick={() => confirm("Stop the application? Its data is kept.") && run(() => stop.run({ deploymentId: d.id }))}>Stop</button> : null}
        </div>
      ) : null}
      {session ? <div className="stack"><div className="small">Paste this on the application's sign-in page. It is not stored here and lasts 30 days.</div><div className="secret mono">{session}</div></div> : null}
      <Failure error={error} />
      {d.verification ? <><h3>Verification against the workbook</h3><Verification rep={d.verification} /></> : null}
    </div>
  );
}

export function Deployment({ v }: { projectId: string; v: any }) {
  if (!v.deployments.length) return <Empty title="Nothing deployed yet">Generate an approved version first.</Empty>;
  return <div className="section">{v.deployments.map((d: any) => <DeploymentCard key={d.id} d={d} />)}</div>;
}
