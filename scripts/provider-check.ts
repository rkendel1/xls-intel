/**
 * Checks a model provider for the owner interview (assist/interview.ts) the way SI calls it: through AppPort Services'
 * `streamGeneration`, the code FeltKit's `ctx.model.generate` runs. The provider is configuration, never code:
 *
 *   SI_ASSIST_PROTOCOL  openai | anthropic             (default openai: OpenAI-compatible chat completions)
 *   SI_ASSIST_ENDPOINT  base URL                        (e.g. https://api.tokenfactory.nebius.com/v1)
 *   SI_ASSIST_MODEL     the provider's model ID         (required for the live checks)
 *   SI_ASSIST_KEY       credential                      (optional: a network secret the sandbox injects also works;
 *                                                        then pass any placeholder)
 *
 *   node scripts/provider-check.ts            failure handling only: nothing needs a credential
 *   node scripts/provider-check.ts --live     also a real generation and an unknown model at the endpoint
 *
 * What is sent: a fixed one-line prompt ("Reply with the single word OK"). No workbook, question or evidence.
 * Each line records protocol, endpoint and model, and the outcome or the problem streamGeneration reported.
 */
import { createServer, type Server } from "node:http";
import { IntelligenceGenerationError, streamGeneration } from "@appport/services";

const protocol = process.env.SI_ASSIST_PROTOCOL ?? "openai";
const endpoint = process.env.SI_ASSIST_ENDPOINT ?? "https://api.tokenfactory.nebius.com/v1";
const model = process.env.SI_ASSIST_MODEL ?? "";
const key = process.env.SI_ASSIST_KEY;
const live = process.argv.includes("--live");
const PROMPT = [{ role: "user" as const, content: "Reply with the single word OK." }];

type Row = { check: string; protocol: string; endpoint: string; model: string; expected: string; outcome: string; ms: number; pass: boolean };
const rows: Row[] = [];
async function run(check: string, expected: string, conn: { endpoint: string; model: string; credential?: string; timeoutMs?: number }, proto = protocol) {
  const t0 = Date.now();
  let outcome: string;
  try {
    const g = await streamGeneration(proto, { provider: "si-assist", ...conn }, { messages: PROMPT, maxTokens: 1024 });
    // An empty or cut-off reply is not a working generation: a reasoning model can spend a small allowance thinking.
    outcome = `${g.finish === "stop" && g.text.trim() ? "ok" : "no_answer"}: finish=${g.finish} text=${JSON.stringify(g.text.trim().slice(0, 40))} usage=${JSON.stringify(g.usage)}`;
  } catch (e) {
    outcome = e instanceof IntelligenceGenerationError ? `${e.problem}: ${e.message.slice(0, 160)}` : `thrown: ${(e as Error).message.slice(0, 160)}`;
  }
  const row = { check, protocol: proto, endpoint: conn.endpoint, model: conn.model || "(none)", expected, outcome, ms: Date.now() - t0, pass: outcome.startsWith(expected) };
  rows.push(row);
  console.log(`${row.pass ? "PASS" : "FAIL"}  ${check.padEnd(28)} ${row.protocol} ${row.endpoint} [${row.model}] → ${outcome} (${row.ms} ms)`);
}

// A local stand-in for a provider that misbehaves: a stream that is not JSON, a server that never answers, an error.
const server: Server = createServer((req, res) => {
  if (req.url?.startsWith("/garbage/")) { res.writeHead(200, { "content-type": "text/event-stream" }); res.end("data: this is not json\n\n"); return; }
  if (req.url?.startsWith("/hang/")) return; // never answers
  if (req.url?.startsWith("/nomodel/")) { res.writeHead(404, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "The model `no-such-model` does not exist" } })); return; }
  res.writeHead(500); res.end();
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const local = `http://127.0.0.1:${(server.address() as any).port}`;

try {
  // The real endpoint, without a credential: it must be refused, and reported as such (not as an outage).
  await run("endpoint, no credential", "credential_refused", { endpoint, model: model || "unknown" });
  await run("endpoint, wrong credential", "credential_refused", { endpoint, model: model || "unknown", credential: "not-a-real-key" });
  await run("unreachable host", "unavailable", { endpoint: "https://si-assist-check.invalid/v1", model: "x", credential: "stand-in-credential" });
  await run("stream that is not JSON", "malformed", { endpoint: `${local}/garbage`, model: "x", credential: "stand-in-credential" });
  await run("no answer within timeout", "timeout", { endpoint: `${local}/hang`, model: "x", credential: "stand-in-credential", timeoutMs: 1000 });
  await run("unknown model (stand-in)", "provider_error", { endpoint: `${local}/nomodel`, model: "no-such-model", credential: "stand-in-credential" });
  await run("unknown protocol", "unknown_protocol", { endpoint, model: "x" }, "carrier-pigeon");
  if (live) {
    if (!model) throw new Error("--live needs SI_ASSIST_MODEL");
    await run("live generation", "ok", { endpoint, model, credential: key ?? "injected-by-sandbox" });
    await run("live unknown model", "provider_error", { endpoint, model: "si-assist/no-such-model", credential: key ?? "injected-by-sandbox" });
  }
} finally {
  server.close();
  server.closeAllConnections();
}
const failed = rows.filter((r) => !r.pass).length;
console.log(`\n${rows.length - failed}/${rows.length} as expected${live ? "" : " (live checks not run: pass --live with a credential)"}`);
process.exit(failed ? 1 : 0);
