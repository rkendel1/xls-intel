import { useState } from "react";
import { useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Badge, Failure, Hero, Loading, More, Mono, useRun } from "../ui";
import { go } from "../App";
import { DecisionCard, Rewording, type Shown } from "./decisions";

const CLASSES = ["OBSERVED", "INFERRED", "PROPOSED"] as const;
const MEANING: Record<string, string> = {
  OBSERVED: "stated by the workbook itself: a formula, a validation list, a value",
  INFERRED: "an interpretation of what the workbook shows, with how sure it is and why",
  PROPOSED: "a change to how the work is done; nothing proposed is built unless you accept it",
};

function Evidence({ projectId, keys }: { projectId: string; keys: string[] }) {
  const ev = useQueryState(api.analysis.evidenceFor, { projectId, keys: keys.slice(0, 100) });
  if (ev.data === undefined) return <Loading label="Finding the cells" />;
  return (
    <table className="t" style={{ marginTop: 8 }}>
      <thead><tr><th>Where</th><th>What</th><th>Detail</th></tr></thead>
      <tbody>{(ev.data as any[]).map((e) => (
        <tr key={e.key}><td><Mono>{e.sheet ? `${e.sheet}!${e.range ?? ""}` : "workbook"}</Mono></td><td>{e.kind}</td>
          <td>{e.detail}{e.formula ? <div><Mono>={e.formula}</Mono></div> : null}{Array.isArray(e.values) && e.values.length ? <div className="small muted">values: {e.values.slice(0, 12).map(String).join(", ")}{e.values.length > 12 ? " …" : ""}</div> : null}</td></tr>
      ))}</tbody>
    </table>
  );
}

function FindingRow({ f, projectId }: { f: any; projectId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="finding">
      <div className="spread"><div><Badge value={f.classification} /> <span className="tiny muted">{f.category}</span> <strong>{f.title}</strong></div>
        {f.confidence ? <span className="tiny muted">confidence: {f.confidence}</span> : null}</div>
      <div style={{ marginTop: 4 }}>{f.statement}</div>
      {f.basis ? <div className="small muted">Why: {f.basis}</div> : null}
      <div className="row small" style={{ marginTop: 4 }}>
        <span className="muted">{f.source}</span>
        {f.evidence.length ? <button className="btn ghost small" onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"} evidence ({f.evidence.length})</button> : <span className="muted">no cell evidence</span>}
      </div>
      {open ? <Evidence projectId={projectId} keys={f.evidence} /> : null}
    </div>
  );
}

function Question({ q, projectId }: { q: any; projectId: string }) {
  const answer = useMutation(api.analysis.answer);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useRun();
  return (
    <div className="finding">
      <div><strong>{q.question}</strong></div>
      <div className="small muted">{q.why}</div>
      {q.answer ? <div className="small" style={{ marginTop: 4 }}>Answered by {q.answer.by.name ?? q.answer.by.id}: <strong>{[q.answer.choice, q.answer.text].filter(Boolean).join(": ")}</strong></div> : null}
      <div className="row" style={{ marginTop: 6, flexWrap: "wrap" }}>
        {(q.options ?? []).map((o: string) => <button key={o} className={`btn small ${q.answer?.choice === o ? "primary" : ""}`} disabled={busy} onClick={() => run(() => answer({ projectId, questionId: q.id, choice: o }))}>{o}</button>)}
        {q.impact === "critical" && q.options?.length ? null : <>
          <input className="input" style={{ maxWidth: 320 }} aria-label="Your answer" placeholder={q.options?.length ? "Or say it in your words" : "Your answer"} value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn small" disabled={busy || !text.trim()} onClick={() => run(async () => { await answer({ projectId, questionId: q.id, text: text.trim() }); setText(""); })}>Answer</button>
        </>}
      </div>
      <Failure error={error} />
      {q.evidence.length ? <button className="btn ghost small" onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"} the cells</button> : null}
      {open ? <Evidence projectId={projectId} keys={q.evidence} /> : null}
    </div>
  );
}

function Inventory({ projectId }: { projectId: string }) {
  const inv = useQueryState(api.analysis.inventory, { projectId });
  if (inv.error) return <Failure error={inv.error} />;
  if (inv.data === undefined) return <Loading label="Reading the inventory" />;
  const i = inv.data as any;
  return (
    <div className="panel panel-pad stack">
      <h2>What is in the workbook</h2>
      <div className="small muted">Recomputed {i.recompute.checked} formulas with the engine: {i.recompute.matched} match the workbook's own results, {i.recompute.mismatched.length} differ, {i.recompute.volatile.length} depend on today's date (not compared), {i.recompute.unsupported.length} use functions the engine does not evaluate.</div>
      {i.workbook.warnings.length ? <ul className="small">{i.workbook.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul> : null}
      <table className="t">
        <thead><tr><th>Sheet</th><th>Visibility</th><th>Used</th><th>Cells</th><th>Formulas</th><th>Regions</th><th>Validation</th><th>Cond. formats</th><th>Merged</th></tr></thead>
        <tbody>{i.sheets.map((s: any) => (
          <tr key={s.name}><td><strong>{s.name}</strong></td><td>{s.state}</td><td><Mono>{s.usedRange}</Mono></td><td>{s.cellCount}</td><td>{s.formulaCount}</td>
            <td>{s.regions.map((r: any) => <div key={r.range}><Mono>{r.range}</Mono> · {r.rowCount} rows · {r.columns.map((c: any) => c.header).filter(Boolean).join(", ")}</div>)}</td>
            <td>{s.validations.length}</td><td>{s.conditionalFormats.length}</td><td>{s.merged.length}</td></tr>
        ))}</tbody>
      </table>
      {i.workbook.definedNames.length ? <div className="small"><strong>Named ranges:</strong> {i.workbook.definedNames.map((n: any) => `${n.name} = ${n.ref}${n.hidden ? " (hidden)" : ""}`).join(" · ")}</div> : null}
      {i.dependencies.length ? <div className="small"><strong>Sheet dependencies:</strong> {i.dependencies.map((d: any) => `${d.from} → ${d.to} (${d.formulas})`).join(" · ")}</div> : null}
      {i.recompute.mismatched.length ? <table className="t"><thead><tr><th>Cell</th><th>Workbook</th><th>Engine</th></tr></thead><tbody>{i.recompute.mismatched.map((m: any) => <tr key={m.sheet + m.ref}><td>{m.sheet}!{m.ref}</td><td>{String(m.cached)}</td><td>{String(m.computed)}</td></tr>)}</tbody></table> : null}
    </div>
  );
}

const NOTABLE = new Set(["duplicate", "anomaly", "exception", "missing", "manual-step"]);

export function Understanding({ projectId, v }: { projectId: string; v: any }) {
  const [cls, setCls] = useState<string>("all");
  const findings = useQueryState(api.analysis.findingsOf, { projectId });
  const interview = useQueryState(api.interview.get, { projectId });
  const spec = useQueryState(api.specs.get, { projectId });
  const all = (findings.data as any[] | undefined) ?? [];
  const shown = cls === "all" ? all : all.filter((f) => f.classification === cls);
  const loaded = (interview.data as { decisions: Shown[] } | undefined)?.decisions;
  const ds = loaded ?? [];
  const yours = ds.filter((d) => d.level !== "confirm");      // what the result depends on
  const handled = ds.filter((d) => d.level === "confirm");    // a default SI stands behind; changeable
  const open = yours.filter((d) => d.standing.state === "open");
  const held = yours.filter((d) => d.standing.state === "held");
  const card = (d: Shown) => <DecisionCard key={d.id} d={d} projectId={projectId}>{d.findings.map((q) => <Question key={q.id} q={q} projectId={projectId} />)}</DecisionCard>;
  const s = (spec.data as any)?.spec;
  const rows = (name: string) => s?.migration.entities.find((m: any) => m.entity === name)?.rows;
  const macros = all.filter((f) => f.category === "macro");
  const notable = all.filter((f) => NOTABLE.has(f.category)).slice(0, 6);
  return (
    <div className="section">
      <Hero eyebrow="What your spreadsheet does" title={v.analysis.purpose}
        action={<button className="btn primary" onClick={() => go(projectId, "process")}>See the app we'd build →</button>}>
        {s ? (
          <div className="cards" style={{ marginTop: 14 }}>
            {s.entities.map((e: any) => (
              <div className="card-s" key={e.name}><h3>{e.label}</h3>
                <div className="small muted">{rows(e.name) ?? 0} records · {e.fields.length} fields{e.fields.some((f: any) => f.calc) ? ` · ${e.fields.filter((f: any) => f.calc).length} calculated` : ""}</div></div>
            ))}
          </div>
        ) : null}
      </Hero>

      <Failure error={interview.error} />
      {!loaded && !interview.error ? <Loading label="Preparing your decisions" /> : null}
      {loaded ? (
        <div className="panel" data-decisions>
          <div className="panel-head">
            <h2>{open.length === 1 ? "One decision for you" : open.length ? `${open.length} decisions for you` : held.length ? "On hold" : "Nothing else needs your decision"}</h2>
            <span className="small muted">{open.length ? "most important first" : held.length ? "You chose to wait. Nothing is built until you change that." : "You can still change any answer."}</span>
          </div>
          {yours.map(card)}
          <Rewording projectId={projectId} wording={(interview.data as any).wording} total={ds.length} />
        </div>
      ) : null}

      {handled.length ? (
        <More summary={<span>{handled.length} smaller point{handled.length === 1 ? "" : "s"} we have a sensible default for: check or change {handled.length === 1 ? "it" : "them"}</span>}>
          <div className="panel">{handled.map(card)}</div>
        </More>
      ) : null}

      {notable.length ? (
        <div className="panel panel-pad stack">
          <h2>Worth knowing about your spreadsheet</h2>
          <ul className="small" style={{ margin: 0 }}>{notable.map((f) => <li key={f.id}>{f.title}</li>)}</ul>
        </div>
      ) : null}

      {macros.length ? (
        <More summary={`What the macros do, read without running them (${macros.length})`}>
          <div className="panel">{macros.map((f) => <FindingRow key={f.id} f={f} projectId={projectId} />)}</div>
        </More>
      ) : null}

      <More summary={`Everything we found, with the cells behind it (${all.length})`}>
        <ul className="small muted" style={{ margin: 0 }}>{CLASSES.map((c) => <li key={c}><Badge value={c} /> {MEANING[c]}</li>)}</ul>
        <div className="panel">
          <div className="panel-head"><div className="row" style={{ flexWrap: "wrap" }}>{["all", ...CLASSES].map((c) => <button key={c} className={`btn small ${cls === c ? "primary" : ""}`} onClick={() => setCls(c)}>{c === "all" ? `All ${all.length}` : `${c} ${all.filter((f) => f.classification === c).length}`}</button>)}</div></div>
          <Failure error={findings.error} />
          {shown.map((f) => <FindingRow key={f.id} f={f} projectId={projectId} />)}
        </div>
      </More>
      <More summary="Workbook inventory: sheets, formulas, recalculation check">
        <Inventory projectId={projectId} />
      </More>
    </div>
  );
}
