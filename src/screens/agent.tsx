import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentEvidence, AgentEvidenceEntry, AgentExecutionState, AgentSessionInfo, AgentStatus } from "@feltdb/feltkit/client";
import { AgentControlBar, AgentUpdateComposer, useAgentControl, useAuth, useFeltKit } from "@feltdb/feltkit/react";
import { ago, Empty, Failure, useMembers, useRun, useTick } from "../ui";
import { TOOL_LABEL, type SessionState } from "../agent-session";

const AGENT = "assistant";

export interface AgentSessions {
  status: AgentStatus | null;
  sessions: Array<AgentSessionInfo & { state: SessionState; waiting: number }>;
  latest: (AgentSessionInfo & { state: SessionState }) | null;
  waiting: number;
  error: unknown;
  refresh(): void;
}

const WORKING: ReadonlyArray<AgentExecutionState> = ["submitted", "running", "model", "tool", "pausing", "interrupting", "resuming"];
const summaryOf = (e: AgentEvidence | null): SessionState => (!e ? "idle" : e.state === "approval" ? "waiting" : e.state === "failed" ? "failed" : WORKING.includes(e.state) ? "working" : "idle");

/**
 * The organization's sessions with its agent and their state, as the server reports it: refreshed every few seconds
 * while the page is open (the agent's work does not depend on it; this only shows it).
 */
export function useAgentSessions(): AgentSessions {
  const client = useFeltKit();
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [sessions, setSessions] = useState<AgentSessions["sessions"]>([]);
  const [error, setError] = useState<unknown>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const agent = client.agent(AGENT);
        const s = await agent.status();
        if (!live) return;
        setStatus(s);
        if (!s.activated) return setSessions([]);
        const list = await agent.sessions();
        const recent = await Promise.all(list.slice(0, 6).map(async (x) => {
          const e = await agent.evidence(x.id).catch(() => null);
          return { ...x, state: summaryOf(e), waiting: e && !e.ended ? e.timeline.filter((t) => t.kind === "approval" && !t.outcome).length : 0 };
        }));
        if (live) { setSessions([...recent, ...list.slice(6).map((x) => ({ ...x, state: "idle" as SessionState, waiting: 0 }))]); setError(null); }
      } catch (e) {
        if (live) setError(e);
      }
    };
    void load();
    const t = setInterval(load, 4000);
    return () => { live = false; clearInterval(t); };
  }, [client, tick]);
  return { status, sessions, latest: sessions[0] ?? null, waiting: sessions.reduce((n, s) => n + s.waiting, 0), error, refresh: () => setTick((n) => n + 1) };
}

const SUGGESTIONS = [
  "Read our customers' requests and propose the most requested thing that is not on the roadmap.",
  "Summarize the discussion on our building features and post the open questions as comments.",
  "Group the customer requests by theme and tell me which features they point to.",
  "Draft a release announcement for what is in Building.",
];

export function Agent({ sessions, prompt, onPromptUsed }: { sessions: AgentSessions; prompt: string | null; onPromptUsed(): void }) {
  useTick();
  const auth = useAuth();
  const client = useFeltKit();
  const [open, setOpen] = useState<string | null>(null);
  const activate = useRun();
  const s = sessions.status;
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !sessions.sessions[0]) return;
    opened.current = true;
    if (!prompt) setOpen(sessions.sessions[0].id);
  }, [sessions.sessions, prompt]);
  if (!s) return sessions.error ? <Failure error={sessions.error} /> : <Empty title="Loading the agent…" />;
  return (
    <div className="stack loose">
      <div className="page-head"><div><div className="eyebrow">Agent</div><h1>{s.displayName}</h1></div>
        {s.activated ? <button className="btn agent" onClick={() => setOpen(null)}>New conversation</button> : null}</div>
      <section className="panel">
        <div className="agent-head">
          <div className="agent-avatar" aria-hidden>✦</div>
          <div className="grow stack tight">
            <div className="row wrap"><strong>{s.activated ? "Member of this organization" : "Not active here"}</strong><span className={`badge ${s.state === "ready" ? "ok" : "warn"}`}>{s.state === "ready" ? "Running" : s.state}</span></div>
            <p className="small muted">It reads the product and your customers’ requests, comments on features, and proposes roadmap items. It works only through this application’s capabilities, as a member with the agent role, under the permissions of the person it works with. Every proposal waits for a person’s approval. The app works fully without it.</p>
          </div>
          {!s.activated && auth.can("feltkit.workers.write") ? <button className="btn agent" disabled={activate.busy} onClick={() => activate.run(async () => { await client.agent(AGENT).activate(); sessions.refresh(); })}>Activate</button> : null}
        </div>
        <details className="panel-pad" style={{ borderTop: "1px solid var(--line)" }}>
          <summary className="small" style={{ cursor: "pointer" }}>What it can do ({s.capabilities.length} capabilities)</summary>
          <div className="chips" style={{ marginTop: 10 }}>
            {s.capabilities.map((c) => <span key={c.capability} className={`badge ${c.approval === "required" ? "warn" : ""}`} title={c.allowed ? "" : "You may not call this, so it cannot do it for you"}>{c.capability}{c.approval === "required" ? " · needs approval" : ""}{c.allowed ? "" : " · not for you"}</span>)}
          </div>
        </details>
        <Failure error={activate.error ?? sessions.error} />
      </section>
      {s.activated ? (
        <div className="work">
          <div className="stack tight streams" aria-label="Conversations">
            {sessions.sessions.map((x) => (
              <button key={x.id} aria-current={open === x.id} onClick={() => setOpen(x.id)}>
                <span className="small clip" style={{ fontWeight: 600 }}>{x.title}</span>
                <span className="row tiny muted">{x.waiting ? <span className="badge warn">Waiting</span> : x.state === "working" ? <span className="badge agent">Working</span> : null}{ago(x.createdAt)}</span>
              </button>
            ))}
            {!sessions.sessions.length ? <p className="small muted" style={{ padding: 8 }}>No conversations yet.</p> : null}
          </div>
          {open ? <Session key={open} id={open} taskId={sessions.sessions.find((x) => x.id === open)?.taskId} onChanged={sessions.refresh} /> : <NewSession prompt={prompt} onPromptUsed={onPromptUsed} onStarted={(id) => { setOpen(id); sessions.refresh(); }} />}
        </div>
      ) : <Empty title="Activate the agent to work with it">Activation makes it a member of this organization with the agent role. You can remove it from Team at any time.</Empty>}
    </div>
  );
}

function NewSession({ prompt, onPromptUsed, onStarted }: { prompt: string | null; onPromptUsed(): void; onStarted(id: string): void }) {
  const client = useFeltKit();
  const [text, setText] = useState(prompt ?? "");
  const { busy, error, run } = useRun();
  useEffect(() => { if (prompt) { setText(prompt); onPromptUsed(); } }, [prompt]);
  const start = (message: string) => run(async () => onStarted((await client.agent(AGENT).start(message)).sessionId));
  return (
    <section className="panel">
      <div className="panel-head"><h2>New conversation</h2></div>
      <div className="suggest" style={{ paddingTop: 14 }}>{SUGGESTIONS.map((s) => <button key={s} className="chip" onClick={() => setText(s)}>{s}</button>)}</div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void start(text.trim()); }}>
        <label className="sr" htmlFor="agent-new">Message the agent</label>
        <textarea id="agent-new" className="textarea grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Give it instructions, context or a question" style={{ height: 88 }} />
        <button className="btn agent" disabled={busy || !text.trim()}>{busy ? "Starting…" : "Send"}</button>
      </form>
      <div style={{ padding: "0 14px 14px" }}><Failure error={error} /></div>
    </section>
  );
}

const STATE_LABEL: Record<AgentExecutionState, { label: string; tone: string }> = {
  idle: { label: "Idle", tone: "" },
  submitted: { label: "Submitted: waiting to start", tone: "agent" },
  running: { label: "Running", tone: "agent" },
  model: { label: "Running: model step", tone: "agent" },
  tool: { label: "Running: using a tool", tone: "agent" },
  approval: { label: "Waiting for your approval", tone: "warn" },
  pausing: { label: "Pausing: finishing its current step", tone: "warn" },
  paused: { label: "Paused", tone: "warn" },
  interrupting: { label: "Interrupting", tone: "warn" },
  interrupted: { label: "Interrupted", tone: "warn" },
  resuming: { label: "Resuming", tone: "agent" },
  completed: { label: "Done", tone: "ok" },
  failed: { label: "Failed", tone: "danger" },
  stopped: { label: "Stopped", tone: "danger" },
};
const EFFECT: Record<string, { label: string; tone: string; title: string }> = {
  changed: { label: "Changed", tone: "ok", title: "The application recorded this change as done." },
  attempted: { label: "Attempted", tone: "danger", title: "It started and did not complete: the application recorded no change." },
  "not-run": { label: "Not run", tone: "", title: "It never started: its approval was not given." },
  unknown: { label: "Outcome unknown", tone: "warn", title: "No outcome is recorded yet." },
  read: { label: "Read", tone: "", title: "It only read data." },
  outside: { label: "Outside the app", tone: "", title: "A tool outside this application: its effect is not the application's to confirm." },
};
const STAGES = ["received", "delivered", "incorporated", "completed"] as const;

/**
 * One conversation, from what the server recorded: its state now, what is waiting on you, the updates you sent and
 * how far each got, and the record of what happened. Readable after it was stopped.
 */
function Session({ id, taskId, onChanged }: { id: string; taskId?: string; onChanged(): void }) {
  const client = useFeltKit();
  const members = useMembers();
  const [evidence, setEvidence] = useState<AgentEvidence | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [text, setText] = useState("");
  const send = useRun();
  const answer = useRun();
  const control = useAgentControl(taskId ?? "skip");
  const reading = useRef<{ busy: boolean; again: boolean }>({ busy: false, again: false });
  const reload = useCallback(async () => {
    if (reading.current.busy) { reading.current.again = true; return; }
    reading.current.busy = true;
    try {
      do {
        reading.current.again = false;
        await client.agent(AGENT).evidence(id).then((e) => { setEvidence(e); setLoadError(null); }, setLoadError);
      } while (reading.current.again);
    } finally { reading.current.busy = false; }
  }, [client, id]);
  // The runtime's stream and the lifecycle's events say when something changed; the evidence is then read again.
  const ended = evidence?.ended ?? false;
  useEffect(() => (ended ? undefined : client.agent(AGENT).follow(id, () => void reload())), [client, id, reload, ended]);
  useEffect(() => { void reload(); }, [reload, control.state?.revision]);
  useEffect(() => { if (evidence) onChanged(); }, [evidence?.state]);
  const name = (who: string) => members.get(who.replace(/^user:/, ""))?.name ?? who.replace(/^user:/, "");
  const respond = (interactionId: string, decision: "approve" | "deny") => answer.run(async () => { await client.agent(AGENT).answer(id, interactionId, decision); await reload(); onChanged(); });
  if (!evidence) return <section className="panel">{loadError ? <Failure error={loadError} /> : <Empty title="Loading the conversation…" />}</section>;
  const s = STATE_LABEL[evidence.state];
  const held = evidence.control && evidence.control.mode !== "running";
  const waiting = evidence.ended ? [] : evidence.timeline.filter((e): e is Extract<AgentEvidenceEntry, { kind: "approval" }> => e.kind === "approval" && !e.outcome);
  const working = ["running", "model", "tool", "approval", "pausing", "paused", "interrupting", "resuming", "submitted"].includes(evidence.state);
  return (
    <section className="panel" aria-label="Conversation" data-session={id}>
      <div className="panel-head">
        <span className={`badge ${s.tone} exec-state`} data-state={evidence.state} aria-label="Agent state">{s.label}</span>
        {taskId && !evidence.ended ? <Controls taskId={taskId} control={control} /> : null}
      </div>
      {waiting.length ? (
        <div className="waiting-on-you" aria-label="Waiting on you">
          {waiting.map((a) => (
            <div key={a.interactionId} className="approval">
              <div className="spread"><strong>{a.prompt}</strong><span className="badge warn">Needs your approval</span></div>
              <p className="small">An approval lets the agent run exactly this request, as you. It is separate from pausing: {held ? "the agent is held, so approving is not possible until it is resumed." : "approving does not stop or start anything else."}</p>
              <div className="row">
                <button className="btn primary" disabled={answer.busy || Boolean(held)} title={held ? "Resume the agent first: approving runs the call." : ""} onClick={() => void respond(a.interactionId, "approve")}>Approve</button>
                <button className="btn" disabled={answer.busy} onClick={() => void respond(a.interactionId, "deny")}>Deny</button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {evidence.updates.length ? (
        <div className="updates" aria-label="Your updates">
          {evidence.updates.map((u) => {
            const stage = u.state === "incorporated" && u.turn === "completed" ? "completed" : u.state;
            return (
              <div key={u.instructionId} className="update" data-state={stage}>
                <div className="spread"><span className="small">“{u.text ?? u.note ?? "An update is coming"}”</span><span className="tiny muted">{name(u.from)}</span></div>
                <div className="stages" aria-label="Progress">
                  {STAGES.map((st) => <span key={st} className={`stage ${STAGES.indexOf(st) <= STAGES.indexOf(stage as never) ? "on" : ""}`}>{st[0]!.toUpperCase() + st.slice(1)}</span>)}
                  {["withdrawn", "abandoned", "conflict", "signaled"].includes(u.state) ? <span className="badge warn">{u.state}</span> : null}
                </div>
                {u.state === "received" && held ? <span className="tiny muted">Waiting: the agent is {evidence.control?.mode}; it gets this when resumed.</span> : null}
                {u.resolution ? <span className="tiny muted">{u.resolution.note}</span> : null}
                {u.turn && u.turn !== "running" && u.turn !== "completed" ? <span className="tiny muted">The turn it went into ended: {u.turn}.</span> : null}
              </div>
            );
          })}
        </div>
      ) : null}
      <div className="transcript" aria-label="What happened">
        {evidence.timeline.map((e, i) => <Evidence key={i} e={e} answers={evidence.answers} ended={evidence.ended} name={name} />)}
        {evidence.controlHistory.length ? (
          <details className="call"><summary className="small">Control history ({evidence.controlHistory.length})</summary>
            {evidence.controlHistory.map((h, i) => <code key={i}>{new Date(h.at).toLocaleTimeString()} · {h.mode === "running" ? "resumed" : h.mode} by {name(h.by)}{h.note ? `: ${h.note}` : ""}</code>)}
          </details>
        ) : null}
      </div>
      <Failure error={answer.error ?? send.error} />
      {evidence.ended ? (
        <p className="small muted" style={{ padding: "12px 14px", borderTop: "1px solid var(--line)" }}>This conversation was stopped{evidence.stopped ? ` by ${name(evidence.stopped.by)} at ${new Date(evidence.stopped.at).toLocaleString()}` : ""}. It takes no more work; its record stays here.</p>
      ) : taskId && working ? (
        <div style={{ padding: "12px 14px", borderTop: "1px solid var(--line)" }}>
          <AgentUpdateComposer taskId={taskId} control={control} labels showUpdates={false} showControls={false} placeholder="Tell the agent what changed" />
        </div>
      ) : (
        <form className="composer" onSubmit={(e) => { e.preventDefault(); const m = text.trim(); if (m) void send.run(async () => { await client.agent(AGENT).send(id, m); setText(""); await reload(); onChanged(); }); }}>
          <label className="sr" htmlFor="agent-reply">Reply</label>
          <textarea id="agent-reply" className="textarea grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Reply, or give it the next instruction" />
          <button className="btn agent" disabled={send.busy || !text.trim()}>Send</button>
        </form>
      )}
    </section>
  );
}

function Evidence({ e, answers, ended, name }: { e: AgentEvidenceEntry; answers: AgentEvidence["answers"]; ended: boolean; name(who: string): string }) {
  switch (e.kind) {
    case "message": return <div className="bubble user evidence-entry" data-kind="message">{e.text}</div>;
    case "update": return <div className="bubble user evidence-entry" data-kind="update"><div className="tiny" style={{ opacity: 0.8 }}>Update given to the agent</div>{e.text}</div>;
    case "reply": return <div className="bubble assistant evidence-entry" data-kind="reply">{e.text}</div>;
    case "model": return <div className="tiny muted evidence-entry" data-kind="model">Model step {e.outcome ? `· ${e.outcome}` : "· running"}</div>;
    case "held": return <div className="tiny evidence-entry" data-kind="held" style={{ color: "var(--warn)" }}>Held {e.boundary === "tools" ? "before using its tools" : "before its next step"}{e.reason ? `: ${e.reason}` : ""}</div>;
    case "turn": return <div className="tiny muted evidence-entry" data-kind="turn">Turn ended: {e.outcome ?? "settled"}</div>;
    case "approval": {
      const a = answers.find((x) => x.interactionId === e.interactionId);
      return <div className="tiny evidence-entry" data-kind="approval">Asked: {e.prompt} {e.outcome === "approved" || e.outcome === "denied" ? <span className={`badge ${e.outcome === "approved" ? "ok" : "danger"}`}>{e.outcome}{a ? ` by ${name(a.by)}` : ""}</span> : e.outcome || ended ? <span className="badge">not decided{ended ? ": stopped" : `: ${e.outcome}`}</span> : <span className="badge warn">waiting</span>}</div>;
    }
    case "tool": {
      const effect = EFFECT[e.effect]!;
      return (
        <details className="call evidence-entry" data-kind="tool" data-effect={e.effect}>
          <summary className="row"><span className={`badge ${effect.tone}`} title={effect.title}>{effect.label}</span><span>{TOOL_LABEL[e.tool] ?? e.tool}</span><span className="tiny muted">{e.capability ?? e.tool}</span>{e.approved ? <span className="badge accent">approved</span> : null}</summary>
          <code>in: {JSON.stringify(e.input)}</code>
          {e.output !== undefined ? <code>out: {JSON.stringify(e.output).slice(0, 600)}</code> : null}
        </details>
      );
    }
  }
}

/** Steering the session's task: phase, and pause or resume, interrupt, stop (FeltKit's controls, enforced by the server). */
function Controls({ taskId, control }: { taskId: string; control: ReturnType<typeof useAgentControl> }) {
  const e = control.errors;
  const refused = e.pause ?? e.resume ?? e.interrupt ?? e.stop;
  return (
    <div className="stack tight" style={{ alignItems: "flex-end" }}>
      <AgentControlBar taskId={taskId} control={control} hideUpdate labels confirmStop="Stop this conversation? The agent ends it and cannot continue it. Its record stays." />
      {refused ? <span className="tiny control-error" role="alert" style={{ color: "var(--danger)" }}>Not done: {refused.message}</span> : null}
    </div>
  );
}
