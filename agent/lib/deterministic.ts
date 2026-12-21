import { mockModel } from "eve/evals";

/**
 * A scripted model for deterministic runs (SAASKIT_AGENT_MODEL=deterministic). It makes the same choices every time,
 * through the agent's real tools, so a run exercises everything except reasoning: FeltKit's authorization, the
 * person's work grant, the approval of an exact call, durable pauses and FeltDB storage. It reads the product and the
 * customers' requests, and proposes the most requested thing that is not linked to a feature yet (which waits for a
 * person's approval). Then it reports what happened, naming any update a person sent while it worked (so a run shows
 * an update reaching the model). Its text says it is a scripted run. SAASKIT_AGENT_STEP_MS slows each step (default 0),
 * so pausing, interrupting and updating a running agent can be seen and tested.
 */
type Request = { id: string; title: string; status: string; featureId?: string };

export const deterministicModel = mockModel({
  modelId: "saaskit-deterministic",
  provider: "saaskit",
  respond: async ({ toolResults, userMessages }) => {
    const delay = Number(process.env.SAASKIT_AGENT_STEP_MS ?? 0);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(delay, 60_000)));
    const updates = userMessages.filter((m) => m.startsWith("Update from "));
    const noted = updates.length ? ` I took your update into account: ${updates.map((u) => `“${u.replace(/^Update from [^:]+: /, "")}”`).join(", ")}.` : "";
    const done = (name: string) => toolResults.find((r) => r.name === name);
    if (!done("product_overview")) return { toolCalls: [{ name: "product_overview", input: {} }] };
    const listed = done("product_requests_list");
    if (!listed) return { toolCalls: [{ name: "product_requests_list", input: {} }] };
    const open = (listed.output as Request[]).filter((r) => !r.featureId && r.status !== "declined");
    if (!open.length) return `Scripted run: every customer request is already linked to a feature. Nothing to propose.${noted}`;
    const groups = new Map<string, Request[]>();
    for (const r of open) groups.set(r.title.trim().toLowerCase(), [...(groups.get(r.title.trim().toLowerCase()) ?? []), r]);
    const [top] = [...groups.values()].sort((a, b) => b.length - a.length);
    const proposed = done("product_features_propose");
    if (!proposed) {
      return {
        toolCalls: [
          {
            name: "product_features_propose",
            input: {
              title: top![0]!.title,
              description: `Proposed by the product agent (scripted run) from ${top!.length} customer request${top!.length === 1 ? "" : "s"}.`,
              requestIds: top!.map((r) => r.id),
            },
          },
        ],
      };
    }
    return proposed.isError
      ? `Scripted run: I read ${open.length} open request${open.length === 1 ? "" : "s"} and proposed “${top![0]!.title}”; it was not approved, so the roadmap is unchanged.${noted}`
      : `Scripted run: I read ${open.length} open request${open.length === 1 ? "" : "s"} and added “${top![0]!.title}” to the roadmap as an idea, as approved, linked to ${top!.length} request${top!.length === 1 ? "" : "s"}.${noted}`;
  },
});
