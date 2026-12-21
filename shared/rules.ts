/**
 * What the screens decide, shared by the web app (src/) and the native app (native/): no UI, no platform. The server
 * enforces all of it on every call; this is only how a screen words a refusal.
 */

/** A failed call, as a sentence for the person. */
export function describe(error: unknown): string {
  const e = error as { code?: string; message?: string } | null;
  if (e?.code === "FORBIDDEN") return `Not allowed: ${e.message}`;
  if (e?.code === "UNAUTHORIZED") return "Sign in to continue.";
  if (e?.code === "CONFLICT") return e.message ?? "That changed elsewhere. Look again, then try once more.";
  if (e?.code === "UNAVAILABLE") return e.message ?? "The service is not answering right now. Try again in a moment.";
  return e?.message ?? String(error);
}
