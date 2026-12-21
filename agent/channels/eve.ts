import { eveChannel } from "eve/channels/eve";
import { feltkitAuth, feltkitSessionAccess } from "@feltdb/feltkit/agent";

// Only people FeltKit has signed in reach this agent, through the application, each in their organization and with
// a work grant. There is no other way in.
export default eveChannel({ auth: [feltkitAuth()], sessionAccess: feltkitSessionAccess() });
