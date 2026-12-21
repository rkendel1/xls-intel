/**
 * The owner's decisions on the Understanding screen: what SI saw, one question, the choices and what each one does.
 * The findings and cells behind a decision are one click away; nothing technical is shown first.
 */
import { useState } from "react";
import { useAction, useMutation } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Badge, Failure, More, useRun } from "../ui";

export interface Shown {
  id: string; kind: string; level: "blocks" | "decide" | "confirm";
  observed: string; ask: string; matters: string; wordedBy: string;
  own: { observed: string; ask: string; matters: string };
  choices: { id: string; label: string; consequence: string; effect: string; note?: string }[];
  ifUnanswered: string; evidence: string[];
  standing: { state: "open" | "decided" | "held" | "separate"; choice?: string; by?: { id: string; name?: string }; note?: string };
  findings: any[];
}

/** Why the model did not answer, for an owner. The provider's own words stay one click away. */
const failure = (e: string) => {
  const http = /HTTP (\d{3})/.exec(e)?.[1];
  return http === "402" ? "the AI provider's account is out of credit" : http === "401" || http === "403" ? "the AI provider did not accept this environment's key"
    : http === "404" ? "the AI provider does not offer the model set up here" : http === "429" ? "the AI provider is busy" : "the AI provider did not give a usable answer";
};

const host = (endpoint?: string | null) => { try { return new URL(endpoint!).host; } catch { return endpoint ?? ""; } };

export function DecisionCard({ d, projectId, children }: { d: Shown; projectId: string; children: React.ReactNode }) {
  const decide = useMutation(api.interview.decide);
  const at = d.standing;
  const [changing, setChanging] = useState(false);
  const [noting, setNoting] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const { busy, error, run } = useRun();
  const chosen = d.choices.find((c) => c.id === at.choice);
  const closed = at.state !== "open" && !changing;
  const choose = (choiceId: string, words?: string) => run(async () => {
    await decide({ projectId, decisionId: d.id, choiceId, ...(words ? { note: words } : {}) });
    setChanging(false); setNoting(null); setNote("");
  });
  return (
    <div className="finding decision" data-decision={d.id} data-state={at.state}>
      <div className="row" style={{ flexWrap: "wrap" }}>
        {d.level === "blocks" && at.state !== "decided" ? <Badge value="critical" label={at.state === "held" ? "On hold: nothing is built" : "Needed before anything is built"} /> : null}
        {d.wordedBy !== "si" ? <Badge value="outline" label="AI wording, checked" /> : null}
      </div>
      {d.observed ? <div>{d.observed}</div> : null}
      <h3 className="ask">{d.ask}</h3>
      {closed ? (
        <div className="row spread">
          <div>
            <div>{at.state === "separate" ? <strong>Answered one by one</strong> : <><span aria-hidden>{at.state === "held" ? "‖" : "✓"}</span> <strong>{chosen?.label}</strong></>}{at.note ? <span>: “{at.note}”</span> : null}{at.by ? <span className="small muted"> · {at.by.name ?? at.by.id}</span> : null}</div>
            {chosen ? <div className="small muted">{chosen.consequence}</div> : null}
          </div>
          <button className="btn ghost small" onClick={() => setChanging(true)}>Change</button>
        </div>
      ) : (
        <>
          <div className="small muted">{d.matters}</div>
          <div className="choices" role="group" aria-label={d.ask}>
            {d.choices.map((c) => (
              <div key={c.id} className="choice">
                <button className={`btn small ${at.choice === c.id ? "primary" : ""}`} disabled={busy} aria-expanded={c.note ? noting === c.id : undefined}
                  onClick={() => (c.note ? setNoting(noting === c.id ? null : c.id) : void choose(c.id))}>{c.label}</button>
                <div className="small muted">{c.consequence}</div>
                {noting === c.id ? (
                  <form className="row note" onSubmit={(e) => { e.preventDefault(); void choose(c.id, note.trim()); }}>
                    <input className="input" aria-label={c.note} placeholder={c.note} value={note} maxLength={1500} onChange={(e) => setNote(e.target.value)} autoFocus />
                    <button className="btn small primary" disabled={busy || !note.trim()}>Save</button>
                  </form>
                ) : null}
              </div>
            ))}
          </div>
          <div className="small"><span className="muted">If you don't answer:</span> {d.ifUnanswered}</div>
        </>
      )}
      <Failure error={error} />
      <More summary={<span className="small">Where this comes from ({d.findings.length === 1 ? "1 finding" : `${d.findings.length} findings`})</span>}>
        {d.wordedBy !== "si" ? <div className="small"><div className="muted">SI's own words, before {d.wordedBy.replace(/^model:/, "")} reworded them:</div>{d.own.observed} {d.own.ask} {d.own.matters}</div> : null}
        {children}
      </More>
    </div>
  );
}

/** Asking a model to reword the decisions: what is sent and where, before it is sent; and what came of it. */
export function Rewording({ projectId, wording, total }: { projectId: string; wording: any; total: number }) {
  const provider = useAction(api.interview.provider);
  const reword = useAction(api.interview.reword);
  const [target, setTarget] = useState<any>(null);
  const { busy, error, run } = useRun();
  const m = wording?.model;
  return (
    <div className="rewording small">
      {wording?.status === "worded" ? <span className="muted">{wording.accepted} of {total} worded more plainly by {m.model} at {host(m.endpoint)}, checked against your spreadsheet. {total - wording.accepted > 0 ? `The other ${total - wording.accepted} keep SI's words. ` : ""}Choices and what they do are always SI's.</span>
        : wording?.status === "failed" ? <div className="muted">The AI wording did not work: {failure(wording.error ?? "")}. These are SI's own words, and everything here works without it.<More summary="What the provider said"><div className="small" style={{ overflowWrap: "anywhere" }}>{wording.error}</div></More></div>
        : <span className="muted">SI wrote these itself, without AI.</span>}
      {target ? (
        target.ready ? (
          <div className="row" style={{ flexWrap: "wrap" }}>
            <span>Send these decisions and the cells they quote, not your workbook, to the AI model set up here, <strong>{target.model}</strong> (provider: {target.provider})?</span>
            <button className="btn small primary" disabled={busy} onClick={() => run(async () => { await reword.run({ projectId }); setTarget(null); })}>{busy ? "Rewording…" : "Send"}</button>
            <button className="btn ghost small" disabled={busy} onClick={() => setTarget(null)}>Cancel</button>
          </div>
        ) : <span className="muted">No AI model is set up for this environment. You don't need one.</span>
      ) : <button className="btn ghost small" disabled={busy} onClick={() => run(async () => setTarget(await provider.run({})))}>{wording ? "Try the wording again" : "Word these more plainly with AI"}</button>}
      <Failure error={error} />
    </div>
  );
}
