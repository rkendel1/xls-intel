import { useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Empty, Failure, useRun, useTick } from "../ui";

const REQUEST: Record<string, { label: string; tone: string }> = {
  new: { label: "New", tone: "warn" },
  reviewed: { label: "Reviewed", tone: "" },
  planned: { label: "Planned", tone: "accent" },
  declined: { label: "Declined", tone: "danger" },
  shipped: { label: "Shipped", tone: "ok" },
};

/** The team's side of customers: who they are and their access, their requests, and what the release workflow did. */
export function Customers({ open }: { open(id: string): void }) {
  useTick();
  const auth = useAuth();
  const list = useQueryState(api.customers.list, {});
  const requests = useQueryState(api.customers.inbox, {});
  const features = useQueryState(api.features.list, {});
  const announcements = useQueryState(api.customers.announcementsList, {});
  const releases = useQueryState(api.site.releaseList, {});
  const setAccess = useMutation(api.customers.setAccess);
  const triage = useMutation(api.customers.triage);
  const retry = useMutation(api.customers.retryAnnouncement);
  const { busy, error, run } = useRun();
  const canManage = auth.can("product.manage");
  const canWrite = auth.can("product.write");
  const titleOf = new Map(((features.data as any[]) ?? []).map((f) => [f.id, f.title]));
  const releaseTitle = new Map(((releases.data as any[]) ?? []).map((r) => [r.id, r.title]));
  return (
    <div className="stack loose">
      <div className="page-head"><div><div className="eyebrow">Customers</div><h1>The people you build for</h1><p className="small muted" style={{ marginTop: 6 }}>Customers join from your public page. They are not members of your organization: they see only what you publish and their own requests.</p></div></div>
      <Failure error={error} />
      <section className="panel">
        <div className="panel-head"><h2>Requests</h2><span className="tiny muted">{((requests.data as any[]) ?? []).filter((r) => r.status === "new").length} new</span></div>
        {((requests.data as any[]) ?? []).length ? (
          <div className="list">
            {((requests.data as any[]) ?? []).map((r) => (
              <div key={r.id} className="item">
                <div className="grow stack tight">
                  <span style={{ fontWeight: 600 }}>{r.title}</span>
                  {r.body ? <span className="small muted">{r.body}</span> : null}
                  <span className="tiny muted">{r.customerName} · {ago(r.createdAt)}{r.featureId ? <> · <button className="btn ghost small" style={{ padding: 0 }} onClick={() => open(r.featureId)}>{titleOf.get(r.featureId) ?? "a feature"}</button></> : null}</span>
                </div>
                <div className="row wrap" style={{ justifyContent: "flex-end" }}>
                  <span className={`badge ${REQUEST[r.status]?.tone ?? ""}`}>{REQUEST[r.status]?.label ?? r.status}</span>
                  {canWrite ? (
                    <>
                      <select className="select" aria-label={`Link “${r.title}” to a feature`} style={{ width: 170 }} value={r.featureId ?? ""} disabled={busy} onChange={(e) => void run(() => triage({ id: r.id, featureId: e.target.value || null }))}>
                        <option value="">Link to a feature…</option>
                        {((features.data as any[]) ?? []).map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}
                      </select>
                      <select className="select" aria-label={`Status of “${r.title}”`} style={{ width: 120 }} value={r.status} disabled={busy} onChange={(e) => void run(() => triage({ id: r.id, status: e.target.value as never }))}>
                        {Object.entries(REQUEST).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                      </select>
                    </>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : <Empty title="No requests yet">Customers send requests from their portal, linked from your public page.</Empty>}
      </section>
      <div className="grid-2">
        <section className="panel">
          <div className="panel-head"><h2>Customers</h2><span className="tiny muted">{((list.data as any[]) ?? []).length}</span></div>
          {((list.data as any[]) ?? []).length ? (
            <div className="list">
              {((list.data as any[]) ?? []).map((c) => (
                <div key={c.accountId} className="item">
                  <div className="grow"><div style={{ fontWeight: 600 }}>{c.name}</div><div className="tiny muted">joined {ago(c.joinedAt)} · {c.requests} request{c.requests === 1 ? "" : "s"}</div></div>
                  <select className="select" aria-label={`Access for ${c.name}`} style={{ width: 110 }} value={c.access} disabled={!canManage || busy} onChange={(e) => void run(() => setAccess({ accountId: c.accountId, access: e.target.value as never }))}>
                    <option value="free">Free</option>
                    <option value="pro">Pro</option>
                  </select>
                </div>
              ))}
            </div>
          ) : <Empty title="No customers yet" />}
        </section>
        <section className="panel">
          <div className="panel-head"><h2>Release announcements</h2></div>
          <p className="small muted panel-pad" style={{ paddingBottom: 0 }}>Each release tells the customers who follow its features, as a background job that retries on failure and never tells anyone twice.</p>
          {((announcements.data as any[]) ?? []).length ? (
            <div className="list">
              {((announcements.data as any[]) ?? []).map((a) => (
                <div key={a.id} className="item">
                  <div className="grow stack tight">
                    <span style={{ fontWeight: 600 }}>{releaseTitle.get(a.releaseId) ?? "Release"}</span>
                    <span className="tiny muted">{a.state === "sent" ? `Sent to ${a.recipients} customer${a.recipients === 1 ? "" : "s"} ${ago(a.sentAt)}` : a.state === "queued" ? `Queued ${ago(a.queuedAt)}` : "Failed"} · {a.attempts.length} attempt{a.attempts.length === 1 ? "" : "s"}</span>
                  </div>
                  <span className={`badge ${a.state === "sent" ? "ok" : a.state === "queued" ? "warn" : "danger"}`}>{a.state}</span>
                  {canManage ? <button className="btn small" disabled={busy} onClick={() => void run(() => retry({ releaseId: a.releaseId }))}>Run again</button> : null}
                </div>
              ))}
            </div>
          ) : <Empty title="No releases announced yet" />}
        </section>
      </div>
    </div>
  );
}
