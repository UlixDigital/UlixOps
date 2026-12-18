import { canUser } from "@ulixops/shared";
import type { ReactNode } from "react";
import { NavLink } from "@/components/nav-link";
import { NoAccess } from "@/components/no-access";
import { requireSession } from "@/lib/auth";

export default async function SettingsLayout({ children }: Readonly<{ children: ReactNode }>) {
  const { user, org } = await requireSession();
  if (!canUser(user, "settings.manage")) return <NoAccess role={user.role} what="settings" />;
  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        <nav aria-label="Settings" className="flex flex-wrap gap-1 border-b pb-2">
          <NavLink href="/settings" exact>
            General
          </NavLink>
          {canUser(user, "users.manage") && (
            <NavLink href="/settings/users">Users &amp; roles</NavLink>
          )}
          {canUser(user, "secrets.manage") && (
            <NavLink href="/settings/credentials">Credentials</NavLink>
          )}
          {(org.isPlatform ? canUser(user, "secrets.manage") : true) && (
            <NavLink href="/settings/google-drive">Google Drive</NavLink>
          )}
          {org.isPlatform && <NavLink href="/settings/server-health">Server health</NavLink>}
          {org.isPlatform && <NavLink href="/settings/ip-allowlist">IP allowlist</NavLink>}
          {!org.isPlatform && canUser(user, "billing.manage") && (
            <NavLink href="/settings/billing">Billing</NavLink>
          )}
        </nav>
      </div>
      {children}
    </div>
  );
}
