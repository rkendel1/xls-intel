import { useState } from "react";
import { useAction, useAuth } from "@feltdb/feltkit/react";
import { Badge, Fact, Failure, Hero, More, Mono, ago, short, useRun, when } from "../ui";
import { go } from "../App";
import { openApp } from "./generation";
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
  const rt = d.runtime ?? {};
  return (
    <div className="panel panel-pad stack">
      <div className="spread"><h3>{d.appName} · version {d.specVersion}</h3><Badge value={d.status} /></div>
      <div className="facts">
        <Fact label="Address">{d.url}</Fact>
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
      {d.verification ? <><h3>Verification against the workbook</h3><Verification rep={d.verification} /></> : null}
    </div>
  );
}

export function Deployment({ projectId, v }: { projectId: string; v: any }) {
  const auth = useAuth();
  const check = useAction(api.generations.check);
  const stop = useAction(api.generations.stopDeployment);
  const open = useAction(api.generations.openSession);
  const { busy, error, run } = useRun();
  const [health, setHealth] = useState<any>(null);
  const live = v.deployments.find((d: any) => d.status === "running");
  const others = v.deployments.filter((d: any) => d !== live);
  const sum = live?.verification?.summary;
  const notRecalculated = (live?.verification?.items ?? []).filter((i: any) => i.status === "unverified" && /Google Sheets formula/.test(i.subject)).length;
  return (
    <div className="section">
      {live ? (
        <Hero eyebrow={`Version ${live.specVersion}`} title={<>✓ Your app is running</>}
          action={<>
            {auth.can("si.deploy") ? <button className="btn primary" disabled={busy} onClick={() => run(() => openApp(async () => (await open.run({ deploymentId: live.id })) as any))}>Open your app ↗</button> : <a className="btn primary" href={live.url} target="_blank" rel="noreferrer">Open your app ↗</a>}
            <button className="btn" disabled={busy} onClick={() => run(async () => setHealth(await check.run({ deploymentId: live.id })))}>Check it's healthy</button>
          </>}>
          <p>At <a href={live.url} target="_blank" rel="noreferrer">{live.url}</a> since {when(live.startedAt)}. It runs on its own — you can close Spreadsheet Intelligence.</p>
          {sum ? <p className="ok-line">Same results as your spreadsheet: {sum.verified} values checked, {sum.difference} differences.</p> : null}
          {notRecalculated ? <p className="small muted">{notRecalculated} Google Sheets {notRecalculated === 1 ? "calculation was" : "calculations were"} brought over as the values Google showed, not recalculated — as you approved.</p> : null}
          {health ? <p className={health.alive && health.answered ? "ok-line" : "error"}>{health.alive && health.answered ? "✓ Healthy — it answered just now." : `Not answering: ${health.detail}`}</p> : null}
          <Failure error={error} />
        </Hero>
      ) : (
        <Hero eyebrow="Your app" title={v.deployments.length ? "Your app isn't running" : "Not launched yet"}
          action={<button className="btn primary" onClick={() => go(projectId, "generation")}>{v.deployments.length ? "Launch it" : "Build and launch it"} →</button>}>
          <p>{v.deployments.length ? "It was stopped. Its data is kept; launching again brings it back." : "Approve your app, then launch it in one step."}</p>
        </Hero>
      )}
      {live ? (
        <More summary="How we checked it, and where it runs">
          <DeploymentCard d={live} />
          {auth.can("si.deploy") ? <div><button className="btn ghost small" disabled={busy} onClick={() => confirm("Stop the app? Its data is kept.") && run(() => stop.run({ deploymentId: live.id }))}>Stop the app</button></div> : null}
        </More>
      ) : null}
      {others.length ? <More summary={`Earlier versions (${others.length})`}>{others.map((d: any) => <DeploymentCard key={d.id} d={d} />)}</More> : null}
    </div>
  );
}
