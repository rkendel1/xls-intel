import { useEffect, useState, type ReactNode } from "react";

export function describe(error: unknown): string {
  const e = error as { code?: string; message?: string } | null;
  if (e?.code === "FORBIDDEN") return `Not allowed: ${e.message}`;
  if (e?.code === "UNAUTHORIZED" || e?.code === "UNAUTHENTICATED") return "Sign in to continue.";
  return e?.message ?? String(error);
}

export function ago(at: number | string | undefined): string {
  if (at === undefined) return "";
  const ms = Date.now() - (typeof at === "number" ? at : Date.parse(at));
  const s = Math.round(ms / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(Date.now() - ms).toLocaleString();
}
export const when = (at: number | undefined) => (at ? new Date(at).toLocaleString() : "");
export const short = (digest: string | undefined, n = 12) => (digest ? digest.slice(0, n) : "");

export function useTick(ms = 30_000): void {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t); }, [ms]);
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><strong>{title}</strong>{children ? <span className="small">{children}</span> : null}{action}</div>;
}
export function Failure({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="error" role="alert">{describe(error)}</div>;
}
export function Loading({ label = "Loading" }: { label?: string }) {
  return <div className="empty" aria-busy="true"><span className="small">{label}…</span></div>;
}

export function useRun(): { busy: boolean; error: unknown; run: (fn: () => Promise<unknown>) => Promise<boolean>; clear(): void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return {
    busy, error, clear: () => setError(null),
    run: async (fn) => {
      setBusy(true); setError(null);
      try { await fn(); return true; } catch (e) { setError(e); return false; } finally { setBusy(false); }
    },
  };
}

const TONE: Record<string, string> = {
  OBSERVED: "ok", INFERRED: "accent", PROPOSED: "warn",
  verified: "ok", partial: "warn", unverified: "outline", difference: "danger", "approved-change": "accent",
  critical: "danger", material: "warn", minor: "outline",
  new: "outline", analyzing: "accent", rejected: "danger", ready: "accent", approved: "ok", generating: "accent", live: "ok", failed: "danger",
  draft: "outline", superseded: "outline", running: "ok", stopped: "outline",
  queued: "outline", building: "accent", testing: "accent", deploying: "accent", verifying: "accent",
};
export function Badge({ value, label }: { value: string; label?: string }) {
  return <span className={`badge ${TONE[value] ?? ""}`}>{label ?? value}</span>;
}

/** A labelled fact. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="fact"><div className="tiny muted">{label}</div><div>{children}</div></div>;
}

export function Mono({ children }: { children: ReactNode }) { return <code className="mono">{children}</code>; }
