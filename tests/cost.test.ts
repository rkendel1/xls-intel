/** Usage extraction and cost arithmetic (scripts/cost.ts). The usage objects are what the providers sent on 2026-12-21. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { streamGeneration } from "@appport/services";
import { cost, median, normalize, rawUsage, recording } from "../scripts/cost.ts";

const GLM = { prompt_tokens: 19, total_tokens: 36, completion_tokens: 17, completion_tokens_details: { reasoning_tokens: 15 }, prompt_tokens_details: { cached_tokens: 0 }, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 19, reasoning_tokens: 15 };
const OSS = { prompt_tokens: 74, total_tokens: 111, completion_tokens: 37, prompt_tokens_details: { cached_tokens: 64 } };
const QWEN = { prompt_tokens: 15, total_tokens: 17, completion_tokens: 2 };
const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-12, `${a} is not ${b}`);

test("each provider's usage is read as it counts it; what it leaves out is null, not zero", () => {
  assert.deepEqual(normalize("openai", GLM), { uncachedInput: 19, cachedInput: 0, cacheWrite: null, input: 19, output: 17, reasoning: 15, total: 36 });
  assert.deepEqual(normalize("openai", OSS), { uncachedInput: 10, cachedInput: 64, cacheWrite: null, input: 74, output: 37, reasoning: null, total: 111 }, "prompt_tokens includes the cached ones");
  assert.deepEqual(normalize("openai", QWEN), { uncachedInput: 15, cachedInput: null, cacheWrite: null, input: 15, output: 2, reasoning: null, total: 17 });
  assert.deepEqual(normalize("anthropic", { input_tokens: 18, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 4, output_tokens_details: { thinking_tokens: 0 } }),
    { uncachedInput: 18, cachedInput: 1000, cacheWrite: 100, input: 1118, output: 4, reasoning: 0, total: 1122 }, "input_tokens leaves the cached ones out");
  assert.ok(Object.values(normalize("openai", null)).every((v) => v === null));
  assert.throws(() => normalize("openai", { prompt_tokens: 5, prompt_tokens_details: { cached_tokens: 9 }, completion_tokens: 1 }), /9 cached of 5/);
});

test("cost: cached tokens once and at their own price, reasoning never twice, unknown usage never free", () => {
  const glm = { input: 1.4, cachedInput: 0.26, output: 4.4 }, oss = { input: 0.15, cachedInput: 0.1, output: 0.6 };
  near(cost(normalize("openai", GLM), glm).billed, (19 * 1.4 + 17 * 4.4) / 1e6);
  near(cost(normalize("openai", OSS), oss).billed, (10 * 0.15 + 64 * 0.1 + 37 * 0.6) / 1e6);
  near(cost(normalize("openai", OSS), oss).cold, (74 * 0.15 + 37 * 0.6) / 1e6);
  // The provider's own example: 3,108 prompt tokens, 3,072 of them cached, are billed as 36 and 3,072.
  near(cost(normalize("openai", { prompt_tokens: 3108, completion_tokens: 62, prompt_tokens_details: { cached_tokens: 3072 } }), glm).billed, (36 * 1.4 + 3072 * 0.26 + 62 * 4.4) / 1e6);
  near(cost(normalize("openai", OSS), { ...oss, cachedInput: null }).billed, (74 * 0.15 + 37 * 0.6) / 1e6);
  const claude = normalize("anthropic", { input_tokens: 18, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 4 });
  near(cost(claude, { input: 4, cachedInput: 0.2, cacheWrite: 5, output: 20 }).billed, (18 * 4 + 1000 * 0.2 + 100 * 5 + 4 * 20) / 1e6);
  assert.throws(() => cost(claude, { input: 4, cachedInput: 0.2, output: 20 }), /cache writes/);
  assert.deepEqual(cost(normalize("openai", null), glm), { billed: null, cold: null });
  assert.equal(median([3, 1, 2]), 2); assert.equal(median([4, 1, 2, 3]), 2.5);
});

test("a stream's usage is found: one final chunk, or two events with the later one winning", () => {
  const line = (x: unknown) => `data: ${JSON.stringify(x)}\n\n`;
  assert.deepEqual(rawUsage("openai", `${line({ model: "m", choices: [{ delta: { content: "\"usage\":{" } }], usage: null })}${line({ model: "m", choices: [], usage: OSS })}data: [DONE]\n\n`), { usage: OSS, model: "m" });
  const r = rawUsage("anthropic", `event: message_start\n${line({ type: "message_start", message: { model: "c", usage: { input_tokens: 18, output_tokens: 1, service_tier: "standard" } } })}${line({ type: "message_delta", usage: { output_tokens: 4 } })}`);
  assert.deepEqual(r, { usage: { input_tokens: 18, output_tokens: 4, service_tier: "standard" }, model: "c" });
  assert.deepEqual(rawUsage("openai", "data: {\"choi"), { usage: null, model: null }, "cut off: unknown");
});

test("recording leaves the generation as it was, counts the calls, and sends no usage it did not see (local stand-in)", async () => {
  let mode = "ok";
  const server = createServer((_q, res) => {
    if (mode === "refused") { res.writeHead(402); return void res.end("{\"error\":\"no credit\"}"); }
    res.writeHead(200, { "content-type": "text/event-stream" }); res.write(`data: ${JSON.stringify({ model: "m", choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] })}\n\n`);
    if (mode === "hang") return;
    res.end(`data: ${JSON.stringify({ model: "m", choices: [], usage: GLM })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const endpoint = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  const go = async () => { const wire = recording(); const out = await streamGeneration("openai", { provider: "x", model: "m", endpoint, credential: "stand-in", timeoutMs: 300, fetch: wire.fetch } as never, { messages: [{ role: "user", content: "hi" }] }).catch((e) => e as Error); return { out, n: wire.calls.length, status: wire.calls[0].status, u: rawUsage("openai", await wire.calls[0].seen).usage }; };
  try {
    const ok: any = await go(); assert.equal(ok.out.text, "Hi"); assert.equal(ok.n, 1); assert.deepEqual(ok.u, GLM); assert.equal(ok.out.usage.outputTokens, 17);
    mode = "refused"; const no = await go(); assert.equal(no.status, 402); assert.equal(no.n, 1); assert.equal(no.u, null);
    mode = "hang"; const cut = await go(); assert.match((cut.out as Error).message, /did not finish/); assert.equal(cut.u, null, "a timed-out call's cost is unknown");
  } finally { server.closeAllConnections(); server.close(); }
});

test("the application holds no prices, and every recorded price names its source and date", () => {
  const p = JSON.parse(readFileSync(new URL("../docs/evaluation/pricing.json", import.meta.url), "utf8"));
  assert.ok(p.sources.length && p.sources.every((s: any) => /^https:/.test(s.url) && /^\d{4}-\d\d-\d\d$/.test(s.retrieved)));
  for (const m of Object.values<any>(p.models)) assert.ok(m.input > 0 && m.output > 0);
  for (const f of ["feltkit/interview.ts", "assist/wording.ts", "src/screens/decisions.tsx"]) assert.ok(!/pricing\.json|scripts\/cost/.test(readFileSync(new URL(`../${f}`, import.meta.url), "utf8")));
});
