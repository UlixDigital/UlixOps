import {
  PERMISSIONS,
  isAdminRole,
  restrictablePermissions,
  UserDetail,
  canUser,
} from "@ulixops/shared";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { Avatar } from "@/components/avatar";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { describeDevice, formatUtc, ROLE_LABELS, timeAgo } from "@/lib/format";
import { statusOf } from "@/lib/user-status";
import { cn } from "@/lib/utils";
import {
  changeRoleAction,
  newSetupLinkAction,
  resetTwoFactorAction,
  revokeUserSessionAction,
  setAccessAction,
  setActiveAction,
} from "../../actions";
import { RoleTagFields } from "../role-tag-fields";
import { BackLink } from "@/components/back-link";

export const metadata: Metadata = { title: "Manage person · UlixOps" };

export default async function UserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [me, res] = await Promise.all([
    requireSession(),
    /^[a-z0-9]{1,64}$/.test(id) ? apiGet(`/users/${id}`, UserDetail, await apiAuth()) : null,
  ]);
  if (!res?.ok) notFound();
  const { user, sessions } = res.data;
  const self = user.id === me.user.id;
  const iAmSuper = me.user.role === "SUPER_ADMIN";
  // Making someone an Admin, or taking over an Admin's sign-in, is for Super Admins and Owners (A229).
  const iManageAdmins = iAmSuper || me.user.role === "OWNER";
  const adminLocked = !self && isAdminRole(user.role) && !iManageAdmins;
  // Only a Super Admin may change a Super Admin's access (A134); they may also promote an
  // Admin with 2FA to Super Admin (A172).
  const targetSuper = user.role === "SUPER_ADMIN";
  const locked = targetSuper && !iAmSuper;
  const canEditRole = !self && !locked;
  const status = statusOf(user);
  // Access controller: only for people whose role can be limited, never for yourself.
  const controllable = restrictablePermissions(user.role);
  const canControl =
    canUser(me.user, "access.control") && !self && !locked && controllable.length > 0;
  const hidden = <input type="hidden" name="userId" value={user.id} />;

  return (
    <div className="grid gap-4">
      <BackLink href="/settings/users">Users &amp; roles</BackLink>
      <div className="flex flex-wrap items-center gap-3">
        <Avatar
          userId={user.id}
          name={user.name}
          email={user.email}
          version={user.avatarVersion}
          size="lg"
          className="size-14 text-base"
        />
        <h2 className="text-lg font-semibold">{user.name ?? user.email}</h2>
        <span className={cn("rounded-md px-1.5 py-0.5 text-xs font-medium", status.tone)}>
          {status.label}
        </span>
        {self && <span className="text-xs text-muted-foreground">(you)</span>}
      </div>
      <p className="-mt-2 text-sm text-muted-foreground">
        {user.email} · {ROLE_LABELS[user.role]}
        {user.viewTag ? ` · tag “${user.viewTag}”` : ""} · last sign-in {timeAgo(user.lastLoginAt)}
      </p>

      {locked && (
        <Notice>Only a Super Admin can change a Super Admin&apos;s access or sessions.</Notice>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Role</CardTitle>
            <CardDescription>
              {self
                ? "You can't change your own role. Ask another Super Admin."
                : locked
                  ? "Only a Super Admin can change a Super Admin's role."
                  : iAmSuper
                    ? "Super Admin can promote an Admin who has 2FA set up, or demote a Super Admin back to Admin. Every other Admin is alerted."
                    : "Takes effect on their next click."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {canEditRole && (
              <ActionForm
                action={changeRoleAction}
                submitLabel="Save role"
                confirm={
                  iAmSuper
                    ? {
                        title: "Change this person's role?",
                        description:
                          "Promoting to Super Admin lets them approve their own risky actions. Demoting removes that. Other Admins are alerted.",
                      }
                    : undefined
                }
              >
                {hidden}
                <RoleTagFields
                  idPrefix="edit"
                  defaultRole={user.role}
                  defaultViewTag={user.viewTag}
                  includeSuperAdmin={iAmSuper}
                  includeAdmin={iManageAdmins || user.role === "ADMIN"}
                />
              </ActionForm>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Access</CardTitle>
            <CardDescription>Every change here is recorded in the audit log.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="flex flex-wrap items-start gap-2">
              {!self && !adminLocked && (
                <ActionForm
                  action={newSetupLinkAction}
                  submitLabel={
                    user.setupPending ? "Create a new setup link" : "Create a password reset link"
                  }
                  variant="outline"
                  linkNote={
                    user.setupPending
                      ? "New setup link: older links no longer work. Send it to them privately."
                      : "Password reset link: send it privately. When they use it, all their sessions end; they still need their 2FA code."
                  }
                >
                  {hidden}
                </ActionForm>
              )}
              {!self && !adminLocked && !user.setupPending && user.twoFactorEnabled && (
                <ActionForm
                  action={resetTwoFactorAction}
                  submitLabel="Reset 2FA"
                  variant="destructive"
                  confirm={{
                    title: `Reset 2FA for ${user.email}?`,
                    description:
                      "Their authenticator stops working and they are signed out everywhere. At their next sign-in they set up 2FA again. Admins are alerted.",
                  }}
                >
                  {hidden}
                </ActionForm>
              )}
              {!self && (
                <ActionForm
                  action={setActiveAction}
                  submitLabel={user.active ? "Remove access" : "Restore access"}
                  variant={user.active ? "destructive" : "outline"}
                  confirm={
                    user.active
                      ? {
                          title: `Remove access for ${user.email}?`,
                          description:
                            "They are signed out at once and can't sign in until an Admin restores access.",
                        }
                      : undefined
                  }
                >
                  {hidden}
                  <input type="hidden" name="active" value={user.active ? "false" : "true"} />
                </ActionForm>
              )}
            </div>
            {adminLocked && (
              <Notice>
                Only a Super Admin or the company Owner can reset an Admin&apos;s password or 2FA,
                so one Admin cannot take over another.
              </Notice>
            )}
            {!self && !adminLocked && (
              <ul className="grid gap-1 text-sm text-muted-foreground">
                <li>
                  {user.setupPending
                    ? "Setup link: they haven't used theirs yet; a new one replaces it."
                    : "Password reset link: for a forgotten password. They choose a new one."}
                </li>
                {!user.setupPending && user.twoFactorEnabled && (
                  <li>Reset 2FA: for a lost or replaced phone.</li>
                )}
                <li>
                  {user.active
                    ? "Remove access: signs them out and blocks sign-in until restored."
                    : "Restore access: lets them sign in again."}
                </li>
              </ul>
            )}
            {self && (
              <p className="text-sm text-muted-foreground">
                Manage your own sign-in under My account.
              </p>
            )}
          </CardContent>
        </Card>

        {canControl && (
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle className="text-base">Access controller</CardTitle>
              <CardDescription>
                Tick what {user.name ?? user.email} may do; untick to block it. This only takes away
                from their role, never adds. A block applies on their very next click and is
                recorded in the audit log.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ActionForm action={setAccessAction} submitLabel="Save access">
                {hidden}
                <fieldset className="grid gap-2 sm:grid-cols-2">
                  <legend className="sr-only">Permissions</legend>
                  {controllable.map((permission) => (
                    <label
                      key={permission}
                      className="flex items-start gap-2 rounded-md border p-2.5 text-sm"
                    >
                      <input
                        type="checkbox"
                        name="allow"
                        value={permission}
                        defaultChecked={!user.blockedPermissions.includes(permission)}
                        className="mt-1 size-4 accent-primary"
                      />
                      <span className="grid gap-0.5">
                        <span>{PERMISSIONS[permission]}</span>
                        <code className="text-xs text-muted-foreground">{permission}</code>
                      </span>
                    </label>
                  ))}
                </fieldset>
              </ActionForm>
            </CardContent>
          </Card>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Active sessions</CardTitle>
          <CardDescription>Signed-in browsers right now.</CardDescription>
        </CardHeader>
        <CardContent>
          {sessions.length === 0 ? (
            <p className="text-sm text-muted-foreground">Not signed in anywhere.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {sessions.map((session) => (
                <li
                  key={session.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
                >
                  <span>
                    {describeDevice(session.userAgent)}
                    {session.current && (
                      <span className="ml-2 text-xs text-muted-foreground">(this browser)</span>
                    )}
                    <span className="block text-xs text-muted-foreground">
                      {session.ip ?? "no IP"} · signed in {formatUtc(session.createdAt)} · active{" "}
                      {timeAgo(session.lastSeenAt)}
                    </span>
                  </span>
                  <ActionForm
                    action={revokeUserSessionAction}
                    submitLabel="End session"
                    variant="destructive"
                    confirm={{
                      title: "End this session?",
                      description: "That browser is signed out at once.",
                    }}
                  >
                    {hidden}
                    <input type="hidden" name="sessionId" value={session.id} />
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
