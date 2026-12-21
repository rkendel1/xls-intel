/**
 * Token usage and what it costs, for scripts/benchmark-cost.ts. Evaluation only: the application has no prices.
 *
 * FeltKit's receipt keeps input and output totals. Providers send more (cached and reasoning tokens), so the benchmark
 * reads the usage object itself, through the `fetch` a connection accepts. Two differences decide the arithmetic:
 *   - OpenAI-compatible: prompt_tokens INCLUDES cached tokens.  Anthropic: input_tokens EXCLUDES them.
 *   - Reasoning tokens are part of the output count on both. They are shown, never added.
 * What a provider does not report is null, never zero and never estimated.
 */
export type Count = number | null;
export interface Usage {
  /** Prompt tokens billed at the input price. */ uncachedInput: Count;
  cachedInput: Count; cacheWrite: Count;
  /** All prompt tokens. */ input: Count;
  output: Count; reasoning: Count; total: Count;
}
/** USD per million tokens. */
export interface Price { input: number; cachedInput: number | null; cacheWrite?: number | null; output: number }

const num = (v: unknown): Count => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const add = (...xs: Count[]): Count => (xs.some((x) => x === null) ? null : (xs as number[]).reduce((a, b) => a + b, 0));

/** The usage in a finished stream, as the provider sent it. Anthropic sends it in two events: the later one wins per field. */
export function rawUsage(protocol: string, sse: string): { usage: Record<string, any> | null; model: string | null } {
  let usage: Record<string, any> | null = null, model: string | null = null;
  for (const line of sse.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    let d: any; try { d = JSON.parse(line.slice(5)); } catch { continue; }
    model ??= d?.model ?? d?.message?.model ?? null;
    const u = protocol === "anthropic" ? d?.message?.usage ?? d?.usage : d?.usage;
    if (u && typeof u === "object") usage = protocol === "anthropic" ? { ...(usage ?? {}), ...u } : u;
  }
  return { usage, model };
}

export function normalize(protocol: string, u: Record<string, any> | null): Usage {
  if (!u) return { uncachedInput: null, cachedInput: null, cacheWrite: null, input: null, output: null, reasoning: null, total: null };
  if (protocol === "anthropic") {
    const uncachedInput = num(u.input_tokens), cachedInput = num(u.cache_read_input_tokens), cacheWrite = num(u.cache_creation_input_tokens), output = num(u.output_tokens);
    const input = add(uncachedInput, cachedInput ?? 0, cacheWrite ?? 0);
    return { uncachedInput, cachedInput, cacheWrite, input, output, reasoning: num(u.output_tokens_details?.thinking_tokens), total: add(input, output) };
  }
  const input = num(u.prompt_tokens), cachedInput = num(u.prompt_tokens_details?.cached_tokens), output = num(u.completion_tokens);
  if (input !== null && (cachedInput ?? 0) > input) throw new Error(`the provider reports ${cachedInput} cached of ${input} prompt tokens`);
  return { uncachedInput: input === null ? null : input - (cachedInput ?? 0), cachedInput, cacheWrite: null, input, output, reasoning: num(u.completion_tokens_details?.reasoning_tokens), total: num(u.total_tokens) ?? add(input, output) };
}

/** What one call cost in USD at published prices: as billed, and `cold`, as if nothing had been cached. Null when the
 *  usage is unknown. Tokens a provider has no cached price for are billed at the input price. */
export function cost(u: Usage, p: Price): { billed: number | null; cold: number | null } {
  if (u.uncachedInput === null || u.input === null || u.output === null) return { billed: null, cold: null };
  const out = u.output * p.output;
  if (u.cacheWrite && p.cacheWrite == null) throw new Error("cache writes were billed but no price is recorded for them");
  return {
    billed: (u.uncachedInput * p.input + (u.cachedInput ?? 0) * (p.cachedInput ?? p.input) + (u.cacheWrite ?? 0) * (p.cacheWrite ?? 0) + out) / 1e6,
    cold: (u.input * p.input + out) / 1e6,
  };
}

/** A `fetch` that keeps a copy of what was streamed. `seen` resolves when the stream has ended, however it ended. */
export function recording(inner: typeof fetch = fetch) {
  const calls: { status: number | null; seen: Promise<string> }[] = [];
  const f: typeof fetch = async (url, init) => {
    const call = { status: null as number | null, seen: Promise.resolve("") }; calls.push(call);
    const res = await inner(url, init); call.status = res.status;
    const copy = res.clone();
    call.seen = (async () => { let t = ""; const d = new TextDecoder(); try { for await (const c of copy.body as any) t += d.decode(c, { stream: true }); } catch { /* cut off: what arrived is kept */ } return t; })();
    return res;
  };
  return { fetch: f, calls };
}

export const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };
