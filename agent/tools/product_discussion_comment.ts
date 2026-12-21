import { feltkitCapability } from "@feltdb/feltkit/agent";
import capabilities from "../lib/feltkit-capabilities.json" with { type: "json" };

export default feltkitCapability(capabilities["product.discussion.comment"]);
