import { useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Avatar, describeEvent, Empty, Failure, useMembers, useRun, useTick } from "../ui";

/** Everything that happened to the product, newest first: its history, as it was recorded. */
export function Activity({ open }: { open(id: string): void }) {
  useTick();
  const members = useMembers();
  const feed = useQueryState(api.activity.feed, { limit: 100 });
  const entries = (feed.data as any[]) ?? [];
  return (
    <div className="stack loose">
      <div className="page-head"><div><div className="eyebrow">Activity</div><h1>What happened</h1></div></div>
      <Failure error={feed.error} />
      <section className="panel">
        {entries.length ? (
          <div className="list">
            {entries.map((e) => {
              const name = members.get(e.actor)?.name ?? e.actor;
              const linked = e.data.id && e.type.startsWith("feature.") && e.type !== "feature.removed";
              return (
                <button key={e.id} className="tl-item item click" disabled={!linked} onClick={() => linked && open(e.data.id)}>
                  <Avatar name={name} size={26} />
                  <span className="small"><strong>{name}</strong> {describeEvent(e.type, e.data)}</span>
                  <span className="tiny muted">{ago(e.at)}</span>
                </button>
              );
            })}
          </div>
        ) : <Empty title="Nothing yet" />}
      </section>
    </div>
  );
}

/** The caller's notifications: assignments, replies, decisions and status changes on what they follow. */
export function Inbox({ open }: { open(id: string): void }) {
  useTick();
  const list = useQueryState(api.activity.inbox, {});
  const markRead = useMutation(api.activity.markRead);
  const { busy, error, run } = useRun();
  const items = (list.data as any[]) ?? [];
  const unread = items.filter((n) => !n.read).length;
  return (
    <div className="stack loose">
      <div className="page-head">
        <div><div className="eyebrow">Inbox</div><h1>{unread ? `${unread} unread` : "All caught up"}</h1></div>
        {unread ? <button className="btn" disabled={busy} onClick={() => void run(() => markRead({}))}>Mark all read</button> : null}
      </div>
      <Failure error={error ?? list.error} />
      <section className="panel">
        {items.length ? (
          <div className="list">
            {items.map((n) => (
              <button key={n.id} className={`item click ${n.read ? "" : "unread"}`} onClick={() => void run(async () => { if (!n.read) await markRead({ id: n.id }); if (n.data?.featureId) open(n.data.featureId); })}>
                <div className="grow stack tight">
                  <span style={{ fontWeight: n.read ? 400 : 650 }}>{n.title}</span>
                  {n.body ? <span className="small muted clip">{n.body}</span> : null}
                </div>
                <span className="tiny muted">{ago(n.createdAt)}</span>
              </button>
            ))}
          </div>
        ) : <Empty title="No notifications">You hear about features assigned to you, replies to your comments, and decisions on what you discussed.</Empty>}
      </section>
    </div>
  );
}
