import { useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Badge, Failure, Hero, Loading, More, Mono, short, useRun } from "../ui";
import { go } from "../App";

export function SpecView({ spec }: { spec: any }) {
  return (
    <>
      {spec.entities.map((e: any) => (
        <div className="panel panel-pad stack" key={e.name}>
          <div className="spread"><h2>{e.label}</h2><span className="small muted">from {e.source?.sheet}!{e.source?.range} {e.idField ? `· identified by ${e.idField}${e.uniqueId ? " (unique)" : " (not unique in the workbook)"}` : ""}</span></div>
          <table className="t">
            <thead><tr><th>Field</th><th>Type</th><th>Rule</th><th>How it is worked out</th></tr></thead>
            <tbody>{e.fields.map((f: any) => (
              <tr key={f.name}>
                <td><strong>{f.label}</strong> <span className="tiny muted">{f.name}</span>{f.addedBy ? <> <Badge value="approved-change" label="added" /></> : null}</td>
                <td>{f.type}{f.enum ? <div className="tiny muted">{f.enum.join(" · ")}</div> : null}</td>
                <td className="small">{[f.required && "required", f.identifier && "identifier", f.reference && `refers to ${f.reference.entity}.${f.reference.field}${f.reference.enforce ? " (enforced)" : " (not enforced)"}`, f.enforceEnum && "only listed values", f.overridable && "can be overridden, with a reason"].filter(Boolean).join(", ")}</td>
                <td className="small">{f.calc ? <><div>{f.calc.explain}</div><Mono>={f.calc.formula}</Mono>{f.calc.volatile ? <div className="tiny muted">depends on today's date</div> : null}</> : "entered"}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ))}
      <div className="grid-2">
        <div className="panel panel-pad stack"><h2>Settings</h2>
          {spec.parameters.length ? <table className="t"><tbody>{spec.parameters.map((p: any) => <tr key={p.name}><td>{p.label}</td><td><strong>{String(p.value)}</strong></td><td className="tiny muted">{p.source ? `${p.source.sheet}!${p.source.ref}` : "added"}</td></tr>)}</tbody></table> : <span className="muted small">None.</span>}
        </div>
        <div className="panel panel-pad stack"><h2>Workflow</h2>
          {spec.workflows.length ? spec.workflows.map((w: any) => <div key={w.entity}><strong>{w.entity}.{w.field}:</strong> {w.states.join(" → ")} <div className="tiny muted">{w.transitions === "forward-one" ? "one step at a time" : "any order"}{w.stamps.length ? ` · records ${w.stamps.map((s: any) => `${s.field} on ${s.state}`).join(", ")}` : ""}</div></div>) : <span className="muted small">No status column was found.</span>}
        </div>
      </div>
      {spec.reports.length ? <div className="panel panel-pad stack"><h2>Reports</h2>{spec.reports.map((r: any) => <div key={r.name}><strong>{r.label}</strong><div className="small muted">{r.rows.length} rows × {r.rows[0]?.metrics.map((m: any) => m.label).join(", ")}{r.outputs.length ? ` · ${r.outputs.map((o: any) => o.label).join(", ")}` : ""}</div></div>)}</div> : null}
      <div className="grid-2">
        <div className="panel panel-pad stack"><h2>Kept as the workbook does it</h2><ul className="small">{spec.preserved.map((x: string) => <li key={x}>{x}</li>)}</ul></div>
        <div className="panel panel-pad stack"><h2>Changed or added (accepted)</h2><ul className="small">{[...spec.changes, ...spec.added].map((x: string) => <li key={x}>{x}</li>)}</ul>{!spec.changes.length && !spec.added.length ? <span className="muted small">Nothing: a faithful copy.</span> : null}</div>
      </div>
      {spec.rules.length ? <div className="panel panel-pad stack"><h2>Rules</h2><ul className="small">{spec.rules.map((r: any) => <li key={r.text}>{r.text} <span className="tiny muted">{r.kind}</span></li>)}</ul></div> : null}
      <div className="panel panel-pad stack"><h2>Migration</h2><ul className="small">{spec.migration.entities.map((m: any) => <li key={m.entity}>{m.rows} {m.entity} rows from {m.sheet}!{m.range}</li>)}{spec.migration.decisions.map((d: any) => <li key={d.unknown}>{d.decision}</li>)}</ul></div>
    </>
  );
}

const isOn = (f: any) => (f.decision ? f.decision.accepted : f.proposal.defaultAccepted);

export function Process({ projectId }: { projectId: string }) {
  const spec = useQueryState(api.specs.get, { projectId });
  const proposals = useQueryState(api.analysis.findingsOf, { projectId, classification: "PROPOSED" });
  const decide = useMutation(api.analysis.decide);
  const { busy, error, run } = useRun();
  if (spec.error) return <Failure error={spec.error} />;
  if (spec.data === undefined) return <Loading />;
  const { record, spec: s } = spec.data as any;
  const props = ((proposals.data as any[] | undefined) ?? []).filter((f) => f.proposal);
  const label = (name: string) => s.entities.find((e: any) => e.name === name)?.label ?? name;
  const calcs = s.entities.reduce((n: number, e: any) => n + e.fields.filter((f: any) => f.calc).length, 0);
  return (
    <div className="section">
      <Hero eyebrow="The app we'll build" title={s.app.title}
        action={<button className="btn primary" onClick={() => go(projectId, "approval")}>Looks right — continue →</button>}>
        <p>{s.app.purpose}</p>
        <div className="cards" style={{ marginTop: 14 }}>
          {s.entities.map((e: any) => (
            <div className="card-s" key={e.name}><h3>{e.label}</h3>
              <div className="small muted">{e.fields.slice(0, 6).map((f: any) => f.label).join(", ")}{e.fields.length > 6 ? `, +${e.fields.length - 6} more` : ""}</div></div>
          ))}
        </div>
        <ul className="small" style={{ marginTop: 14 }}>
          <li>Every one of your {calcs} calculations works exactly as in your spreadsheet.</li>
          {s.workflows.map((w: any) => <li key={w.entity}>{label(w.entity)} move through {w.states.join(" → ")}.</li>)}
          {s.reports.length ? <li>Your summary {s.reports.length === 1 ? "report is" : "reports are"} built in and always up to date.</li> : null}
          <li>Your existing data comes across: {s.migration.entities.map((m: any) => `${m.rows} ${label(m.entity).toLowerCase()}`).join(", ")}.</li>
        </ul>
        {record.blocking.length ? <div className="error">One thing to settle first: {record.blocking[0]} <button className="btn small" onClick={() => go(projectId, "understanding")}>Answer</button></div> : null}
      </Hero>

      {props.length ? (
        <More summary={<span>{props.filter(isOn).length} of {props.length} suggested improvements included — review or skip any</span>}>
          <div className="panel">
            {props.map((f) => {
              const accepted = isOn(f);
              return (
                <div className="finding spread" key={f.id}>
                  <div className="grow"><strong>{f.title}</strong><div className="small muted">{f.proposal.changes}</div></div>
                  <div className="row">
                    <button className={`btn small ${accepted ? "primary" : ""}`} disabled={busy} aria-pressed={accepted} onClick={() => !accepted && run(() => decide({ projectId, findingId: f.id, accepted: true }))}>Include</button>
                    <button className={`btn small ${!accepted ? "primary" : ""}`} disabled={busy} aria-pressed={!accepted} onClick={() => accepted && run(() => decide({ projectId, findingId: f.id, accepted: false }))}>Skip</button>
                  </div>
                </div>
              );
            })}
          </div>
          <Failure error={error} />
        </More>
      ) : null}

      <More summary="The full specification: every field, rule and calculation">
        <div className="small muted">Version {record.version} · <Mono>{short(record.digest)}</Mono></div>
        {record.material.length ? <div className="small"><strong>Changed since the previous version:</strong><ul>{record.material.map((m: string) => <li key={m}>{m}</li>)}</ul></div> : null}
        {props.length ? <div className="small">{props.map((f) => <div key={f.id}><strong>{f.title}:</strong> {f.statement} <span className="muted">Keeps: {f.proposal.preserves}</span></div>)}</div> : null}
        <SpecView spec={s} />
      </More>
    </div>
  );
}
