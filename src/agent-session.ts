/** How the agent screen names a session's state in its list, and its tools. The state itself is the server's. */

export type SessionState = "working" | "waiting" | "idle" | "failed";

export const TOOL_LABEL: Record<string, string> = {
  product_overview: "Read the product",
  product_requests_list: "Read customer requests",
  product_discussion_read: "Read a discussion",
  product_discussion_comment: "Commented on a feature",
  product_features_propose: "Propose a roadmap item",
  web_search: "Searched the web",
  web_fetch: "Read a web page",
};
