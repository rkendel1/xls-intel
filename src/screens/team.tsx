import { FeltKitAuthStyles, TenantSettings, useAuth } from "@feltdb/feltkit/react";

/** The people in this organization, their roles, and invitations: FeltKit's own panels. */
export function Team() {
  const auth = useAuth();
  return (
    <div className="stack loose">
      <FeltKitAuthStyles />
      <div className="page-head"><div><div className="eyebrow">Team</div><h1>{auth.tenant?.name}</h1><p className="muted small" style={{ marginTop: 6 }}>Owners and admins invite people, set roles and decide. Members build and discuss; viewers follow along and comment.</p></div></div>
      <TenantSettings />
    </div>
  );
}
