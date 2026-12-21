import { useState } from "react";
import { useAction, useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Badge, Fact, Failure, Hero, More, Mono, Track, ago, short, useRun, when } from "../ui";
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

export const STAGES = ["Writing your app", "Building it", "Testing it", "Launching it", "Checking it against your spreadsheet"];
const STAGE_OF: Record<string, number> = { queued: 0, generating: 0, building: 1, testing: 2, deploying: 3, verifying: 4 };

/** Open a running app signed in. The window opens synchronously (so no popup blocker), then gets its one-time link. */
export async function openApp(get: () => Promise<{ url: string; token: string }>) {
  const w = window.open("about:blank", "_blank");
  try { const { url, token } = await get(); if (w) w.location.href = `${url}/#session=${token}`; else location.href = `${url}/#session=${token}`; }
  catch (e) { w?.close(); throw e; }
}

/** Where a finished-but-not-live run stopped. */
function failedAt(g: any) { if (!g.artifact) return g.sourceDigest ? 1 : 0; if (g.tests?.failed) return 2; return g.status === "rejected" ? 4 : 3; }

export function Generation({ projectId, v }: { projectId: string; v: any }) {
  const auth = useAuth();
  const versions = useQueryState(api.specs.versions, { projectId });
  const request = useMutation(api.generations.request);
  const runIt = useAction(api.generations.run);
  const open = useAction(api.generations.openSession);
  const { busy, error, run } = useRun();
  const [result, setResult] = useState<any>(null);
  const approved = ((versions.data as any[]) ?? []).filter((x) => x.status === "approved");
  const latest = [...approved].sort((a, b) => b.version - a.version)[0];
  const live = v.deployments.find((d: any) => d.status === "running");
  const current = live && latest && live.specVersion === latest.version;
  const g = v.generations[0];
  const inFlight = g && !["live", "rejected", "failed"].includes(g.status);
  const canDeploy = auth.can("si.deploy");
  const start = () => run(async () => {
    setResult(null);
    const id = (await request({ projectId, specVersion: latest.version })) as string;
    setResult(await runIt.run({ generationId: id }));
  });

  let hero;
  if (!latest) {
    hero = <Hero eyebrow="Launch" title="Approve your app first" action={<button className="btn primary" onClick={() => go(projectId, "approval")}>Go to approval →</button>}><p>We build only what you've approved.</p></Hero>;
  } else if (inFlight || busy) {
    hero = <Hero eyebrow="Launch" title={live ? "Updating your app…" : "Building and launching your app…"}>
      <p>About a minute. You don't need to do anything{live ? "; your current version keeps running until the new one has passed every check" : ""}.</p>
      <Track stages={STAGES} at={g ? STAGE_OF[g.status] ?? 0 : 0} />
    </Hero>;
  } else if (current) {
    const d = live;
    const sum = d.verification?.summary;
    hero = <Hero eyebrow="Launch" title={<>✓ Your app is live</>}
      action={<>
        <button className="btn primary" disabled={busy} onClick={() => run(() => openApp(async () => (result?.ownerSession ? { url: result.url, token: result.ownerSession } : ((await open.run({ deploymentId: d.id })) as any))))}>Open your app ↗</button>
        <button className="btn" onClick={() => go(projectId, "deployment")}>Manage it</button>
      </>}>
      <p>{sum ? `It gives the same results as your spreadsheet: ${sum.verified} values checked, ${sum.difference} differences.` : ""} Your records are already in it.</p>
      <Track stages={STAGES} at={STAGES.length} done />
    </Hero>;
  } else {
    const failed = g && ["rejected", "failed"].includes(g.status) && g.specVersion === latest.version;
    hero = <Hero eyebrow="Launch" title={failed ? "That didn't go live" : live ? `Ready to update to version ${latest.version}` : "Ready to launch"}
      action={<button className="btn primary" disabled={busy || !canDeploy} onClick={() => start()}>{failed ? "Try again" : live ? "Update my app" : "Build and launch my app"}</button>}>
      {failed ? <p>{g.status === "rejected" ? "It didn't match your spreadsheet, so we didn't launch it." : "Something went wrong while building it."} {live ? "Your current version is still running. " : ""}The details are below.</p>
        : <p>We'll write the app, build it, test it, launch it and check it against your spreadsheet. {live ? "Your current version keeps running until the new one passes." : "Your records come across automatically."}</p>}
      {failed ? <Track stages={STAGES} at={failedAt(g)} failed /> : null}
      {!canDeploy ? <div className="small muted">An owner or admin of your organization launches apps.</div> : null}
    </Hero>;
  }
  return (
    <div className="section">
      {hero}
      <Failure error={error} />
      {result && result.status !== "live" ? <div className="error">Not launched: {result.reason}{result.critical ? ` — ${result.critical.slice(0, 3).join(" · ")}` : ""}</div> : null}
      {v.generations.length ? (
        <More summary={`Technical details: build logs, tests and generated files (${v.generations.length} run${v.generations.length === 1 ? "" : "s"})`}>
          {v.generations.map((x: any) => <GenerationCard key={x.id} g={x} />)}
        </More>
      ) : null}
    </div>
  );
}
