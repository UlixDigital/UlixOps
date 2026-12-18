// Who may do what (spec section 5, Roles). The API enforces this on every protected route;
// the web app uses it only to hide what a role cannot use.
import { z } from "zod";
import type { Role } from "./auth";

export type RoleName = z.infer<typeof Role>;

export const PERMISSIONS = {
  "dashboard.view": "See dashboards and reports",
  "sites.view": "See sites and their status",
  "plugins.view": "See the plugin registry",
  "deployments.view": "See deployments and their logs",
  "notifications.view": "See the in-app alert centre",
  "plugins.upload": "Upload custom plugin versions",
  "plugins.delete":
    "Delete custom plugins or versions from the hub registry (Super Admin; never uninstalls from sites)",
  "deploy.staging": "Deploy to staging environments",
  "deploy.single": "Deploy to a single production site",
  "deploy.bulk.request": "Request a bulk or all-sites rollout (an Admin must approve)",
  "sites.refresh": "Read a site's inventory over SSH (versions, plugins, themes)",
  "site.emergency":
    "Emergency actions on one site (deactivate a plugin, maintenance mode, flush the cache)",
  "sites.manage": "Add, edit and archive sites",
  "secrets.manage": "Manage site credentials and API tokens",
  "users.manage": "Invite users, change roles, reset 2FA",
  "settings.manage": "Change hub settings",
  "vulns.sync": "Fetch the vulnerability feed now (it also runs daily)",
  "dns.manage": "Add, edit and delete Cloudflare DNS records; request a DNS rollback",
  "backups.restore":
    "Restore a site from its Google Drive backup (a second Admin approves; it overwrites the site)",
  "snapshots.delete":
    "Delete hub quick snapshots (Super Admin; never touches Drive full backups or sites)",
  "approvals.decide": "Approve or reject risky actions",
  "audit.view": "Read the audit log",
  "approvals.self":
    "Approve your own risky actions at once (Super Admin or company Owner; every other Admin is alerted)",
  "billing.manage":
    "Choose and pay for the company's plan, change it, and manage payment details (company Owner)",
  "platform.manage":
    "Invite sister companies, set custom site limits, suspend or resume a company (Ulix Super Admin only)",
  "alerts.track":
    "See who saw each alert, who fixed it and whether the fix held; confirm or reject fixes (Super Admin)",
  "access.control":
    "Allow or block individual permissions for Admins and Developers (Super Admin or company Owner)",
} as const;
export type Permission = keyof typeof PERMISSIONS;
export const Permission = z.enum(Object.keys(PERMISSIONS) as [Permission, ...Permission[]]);

const VIEWER: readonly Permission[] = [
  "dashboard.view",
  "sites.view",
  "plugins.view",
  "deployments.view",
  "notifications.view",
];

/** Tag-scoped read-only (A178): dashboards/sites/security/monitoring/reports only via nav. */
const CLIENT_VIEWER: readonly Permission[] = ["dashboard.view", "sites.view"];

const DEVELOPER: readonly Permission[] = [
  ...VIEWER,
  "plugins.upload",
  "deploy.staging",
  "deploy.single",
  "deploy.bulk.request",
  "sites.refresh",
  "site.emergency",
];

export const ROLE_PERMISSIONS: Readonly<Record<RoleName, readonly Permission[]>> = {
  VIEWER,
  CLIENT_VIEWER,
  DEVELOPER,
  ADMIN: Permission.options.filter(
    (p) =>
      p !== "approvals.self" &&
      p !== "alerts.track" &&
      p !== "snapshots.delete" &&
      p !== "plugins.delete" &&
      p !== "platform.manage" &&
      p !== "billing.manage" &&
      p !== "access.control",
  ),
  // Everything an Admin can do, plus self-approve (A134), alert follow-up (A158), and hub
  // registry/snapshot deletes (A188).
  // (Ulix Digital is never billed, so not billing.manage.)
  SUPER_ADMIN: Permission.options.filter((p) => p !== "billing.manage"),
  // A company's Owner (A199): the same powers as Super Admin, inside their own company only
  // (every query is scoped to it). Self-approves risky actions like A134.
  OWNER: Permission.options.filter((p) => p !== "platform.manage"),
};

export function can(role: RoleName, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/**
 * Per-person access control (owner request): a Super Admin (or a company's Owner) can block
 * single permissions for an Admin or Developer. It only ever takes permissions away; nobody
 * gets more than their role allows. The API enforces it on every route; the web hides what's blocked.
 */
export const RESTRICTABLE_ROLES: readonly RoleName[] = ["ADMIN", "DEVELOPER"];
/** Always allowed, so a restricted person can still sign in, look around and read their alerts. */
export const ALWAYS_ALLOWED: readonly Permission[] = [
  "dashboard.view",
  "sites.view",
  "notifications.view",
];

/** The permissions a person's role has that an owner may switch off for them. */
export function restrictablePermissions(role: RoleName): Permission[] {
  if (!RESTRICTABLE_ROLES.includes(role)) return [];
  return ROLE_PERMISSIONS[role].filter(
    (p) => !ALWAYS_ALLOWED.includes(p) && p !== "access.control",
  );
}

/** `can`, minus what was blocked for this person. */
export function canWith(
  role: RoleName,
  blocked: readonly Permission[] | undefined,
  permission: Permission,
): boolean {
  return can(role, permission) && !(blocked ?? []).includes(permission);
}

/** `canWith` for a signed-in person: their role minus any permission blocked for them. */
export function canUser(
  user: { role: RoleName; blockedPermissions?: readonly string[] | undefined },
  permission: Permission,
): boolean {
  return can(user.role, permission) && !(user.blockedPermissions ?? []).includes(permission);
}

/**
 * Who may run a single-site action (Build Order steps 6 and 8). Activating or updating a plugin
 * changes what the site runs, like a deploy, so it follows the deploy permissions; snapshots
 * that only read/write a restore point use the same deploy permission for that environment;
 * restore and the other emergency actions use site.emergency. Agent decisions A55, A72.
 */
export function siteActionPermission(
  action:
    | "plugin.activate"
    | "plugin.deactivate"
    | "plugin.update"
    | "theme.update"
    | "core.update"
    | "plugin.delete"
    | "theme.delete"
    | "snapshot.create"
    | "snapshot.restore"
    | "maintenance"
    | "cache.flush",
  environment: "PRODUCTION" | "STAGING",
): Permission {
  if (
    action === "plugin.activate" ||
    action === "plugin.update" ||
    action === "theme.update" ||
    action === "core.update" ||
    action === "plugin.delete" ||
    action === "theme.delete" ||
    action === "snapshot.create"
  ) {
    return environment === "PRODUCTION" ? "deploy.single" : "deploy.staging";
  }
  return "site.emergency";
}

/** Actions that always need a second person, an Admin, to approve (spec section 5). */
export const RISKY_ACTIONS = [
  "deploy.bulk",
  "deploy.all_sites",
  "site.delete",
  "credential.change",
  "site.bulk_update",
] as const;
export type RiskyAction = (typeof RISKY_ACTIONS)[number];

export type ApprovalDecisionCheck =
  { ok: true } | { ok: false; reason: "not_admin" | "own_request" | "already_decided" };

/**
 * Only an Admin may decide, only while it is pending, and never on their own request, except a
 * Super Admin, who self-approves (A134).
 */
export function canDecideApproval(
  request: { requestedById: string; status: string },
  decider: { id: string; role: RoleName },
): ApprovalDecisionCheck {
  if (!can(decider.role, "approvals.decide")) return { ok: false, reason: "not_admin" };
  if (request.requestedById === decider.id && !can(decider.role, "approvals.self"))
    return { ok: false, reason: "own_request" };
  if (request.status !== "PENDING") return { ok: false, reason: "already_decided" };
  return { ok: true };
}
