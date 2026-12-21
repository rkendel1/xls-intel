import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";
import { feltkitControl } from "@feltdb/feltkit/agent";
import { deterministicModel } from "./lib/deterministic";

// The product agent. Its sessions are stored in FeltDB, under this application's state (FeltKit runs it). It has no
// shell or sandbox: it works on the product only through the application's capabilities (agent/tools/product_*.ts).
//
// The model: any model the agent runtime supports, named here (the default goes through Vercel AI Gateway,
// AI_GATEWAY_API_KEY). SAASKIT_AGENT_MODEL=deterministic runs a scripted model instead (agent/lib/deterministic.ts):
// the same tools, authorization, approvals and storage, with the model's choices fixed, for tests, CI and demos
// without a model key. What it records says so.
const MODEL = "openai/gpt-5-mini";

export default defineAgent({
  model: defineDynamic(async () =>
    process.env.SAASKIT_AGENT_MODEL === "deterministic"
      ? { model: deterministicModel, modelContextWindowTokens: 1_000_000 }
      : { model: process.env.SAASKIT_AGENT_MODEL || MODEL },
  ),
  defaultTools: false,
  // People steer the agent (pause, resume, interrupt, stop, updates) through FeltKit, over HTTP, AppPort and MCP; the
  // agent honours it at every model step and before its tool calls.
  control: feltkitControl(),
  // Sessions are evidence: ending one stops it, and its history (what was asked, done and decided) stays in this
  // application's FeltDB. Without "default", private sessions are deleted when they end.
  experimental: { workflow: { world: "@appport/eve-world-feltdb", retention: "default" } },
});
