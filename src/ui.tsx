import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useFeltKit } from "@feltdb/feltkit/react";
import { describe } from "../shared/rules";

export type Screen = "home" | "roadmap" | "site" | "customers" | "agent" | "activity" | "inbox" | "team";

export function ago(at: number | string | undefined): string {
  if (at === undefined) return "";
  const ms = Date.now() - (typeof at === "number" ? at : Date.parse(at));
  const s = Math.round(ms / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d < 14 ? `${d} d ago` : new Date(Date.now() - ms).toLocaleDateString();
}

/** Re-render every 30 s so "5 min ago" stays true. */
export function useTick(): void {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children ? <span className="small">{children}</span> : null}
      {action}
    </div>
  );
}

export function Failure({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="error" role="alert">{describe(error)}</div>;
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return <div className="empty" aria-busy="true"><span className="small">{label}…</span></div>;
}

/** A button whose action is async: disabled while it runs, its failure shown beside it. */
export function useRun(): { busy: boolean; error: unknown; run: (fn: () => Promise<unknown>) => Promise<boolean>; clear(): void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return {
    busy,
    error,
    clear: () => setError(null),
    run: async (fn) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        return true;
      } catch (e) {
        setError(e);
        return false;
      } finally {
        setBusy(false);
      }
    },
  };
}

/** The organization's members by id: name, and role. */
export function useMembers(): Map<string, { name: string; role: string }> {
  const client = useFeltKit();
  const [members, setMembers] = useState(new Map<string, { name: string; role: string }>());
  useEffect(() => {
    let live = true;
    client.members().then((m) => live && setMembers(new Map(m.map((x: any) => [x.principalId, { name: x.displayName ?? x.email ?? x.principalId, role: x.role }])))).catch(() => undefined);
    return () => { live = false; };
  }, [client]);
  return useMemo(() => members, [members]);
}

export const STATUS: Record<string, { label: string; tone: string }> = {
  idea: { label: "Idea", tone: "outline" },
  planned: { label: "Planned", tone: "accent" },
  building: { label: "Building", tone: "warn" },
  released: { label: "Released", tone: "ok" },
};
export const STATUSES = ["idea", "planned", "building", "released"] as const;

export function StatusBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, tone: "" };
  return <span className={`badge ${s.tone}`}>{s.label}</span>;
}

export function Avatar({ name, size = 24 }: { name: string; size?: number }) {
  const initials = name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.42 }} title={name} aria-label={name}>{initials}</span>;
}

/** How an activity entry reads. */
export function describeEvent(type: string, data: Record<string, any>): string {
  const t = data.title ? `“${data.title}”` : "a feature";
  switch (type) {
    case "product.created": return `created the product ${data.name ?? ""}`;
    case "product.updated": return "updated the product profile";
    case "feature.created": return `added ${t}`;
    case "feature.edited": return `edited ${t}`;
    case "feature.status": return `moved ${t} to ${STATUS[data.to]?.label ?? data.to}`;
    case "feature.assigned": return data.owner ? `assigned ${t}` : `unassigned ${t}`;
    case "feature.comment": return `commented on ${t}`;
    case "feature.comment-deleted": return "deleted a comment";
    case "feature.decision": return `decided on ${t}: ${data.decision ?? ""}`;
    case "feature.removed": return `removed ${t}`;
    case "feature.published": return `put ${t} on the public roadmap`;
    case "feature.unpublished": return `took ${t} off the public roadmap`;
    case "page.published": return "published the public page";
    case "page.unpublished": return "took the public page down";
    case "feature.attachment": return `attached ${data.name} to ${t}`;
    case "feature.attachment-removed": return `removed the file ${data.name}`;
    case "customer.joined": return "joined as a customer";
    case "feedback.new": return `asked for “${data.title}”`;
    case "feedback.triaged": return `triaged “${data.title}”${data.status ? ` as ${data.status}` : ""}`;
    case "customer.access": return `gave ${data.name} ${data.access} access`;
    case "release.published": return `shipped ${data.title ?? "a release"}${data.features?.length ? `: ${data.features.join(", ")}` : ""}`;
    default: return type;
  }
}
