// Contracts for user management (Admins), My account and settings.
import { z } from "zod";
import { AssignableRole, Role, SuperAssignableRole } from "./auth";
import { NotificationPrefs } from "./notifications";
import { PasskeyView } from "./passkeys";
import { Permission } from "./rbac";
import { SiteTag } from "./sites";

const id = z.string().regex(/^[a-z0-9]{1,64}$/);
const iso = z.iso.datetime();
export const RecordId = id;

export const SessionSummary = z.object({
  id,
  createdAt: iso,
  lastSeenAt: iso,
  expiresAt: iso,
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  current: z.boolean(),
});
export type SessionSummary = z.infer<typeof SessionSummary>;

export const UserSummary = z.object({
  id,
  email: z.string(),
  name: z.string().nullable(),
  role: Role,
  /** Site tag for CLIENT_VIEWER; null for other roles (A178). */
  viewTag: z.string().nullable(),
  active: z.boolean(),
  twoFactorEnabled: z.boolean(),
  /** Invited, but the setup link has not been used yet. */
  setupPending: z.boolean(),
  lastLoginAt: iso.nullable(),
  createdAt: iso,
  activeSessions: z.number().int(),
  /** Permissions an owner switched off for this person (access controller). */
  blockedPermissions: z.array(Permission).default([]),
  avatarVersion: z.number().int().nonnegative().default(0),
});
export type UserSummary = z.infer<typeof UserSummary>;

export const UserList = z.object({ users: z.array(UserSummary) });
export const UserDetail = z.object({ user: UserSummary, sessions: z.array(SessionSummary) });
export type UserDetail = z.infer<typeof UserDetail>;

const name = z.string().trim().max(100);

export const InviteUserRequest = z
  .object({
    email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
    name: name.optional(),
    role: AssignableRole,
    /** Required when role is CLIENT_VIEWER (A178). */
    viewTag: SiteTag.optional(),
  })
  .superRefine((body, ctx) => {
    if (body.role === "CLIENT_VIEWER" && !body.viewTag) {
      ctx.addIssue({
        code: "custom",
        path: ["viewTag"],
        message: "Client Viewer needs a site tag",
      });
    }
    if (body.role !== "CLIENT_VIEWER" && body.viewTag) {
      ctx.addIssue({
        code: "custom",
        path: ["viewTag"],
        message: "Only Client Viewer uses a site tag",
      });
    }
  });
export const SetupLinkResponse = z.object({ setupLink: z.url(), expiresAt: iso });
/** PUT /users/:id/access: the full list of permissions to block (empty = role defaults). */
export const UserAccessRequest = z
  .object({ blocked: z.array(Permission).max(64) })
  .superRefine((body, ctx) => {
    if (new Set(body.blocked).size !== body.blocked.length)
      ctx.addIssue({ code: "custom", path: ["blocked"], message: "Duplicate permission" });
  });
export type UserAccessRequest = z.infer<typeof UserAccessRequest>;

export const InviteUserResponse = SetupLinkResponse.extend({ user: UserSummary });

export const UpdateUserRequest = z
  .object({
    /** Super Admin may set SUPER_ADMIN; regular Admins are limited in the route (A172). */
    role: SuperAssignableRole.optional(),
    active: z.boolean().optional(),
    name: name.nullable().optional(),
    /** Set/clear with role; required when role becomes CLIENT_VIEWER (A178). */
    viewTag: SiteTag.nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to change")
  .superRefine((body, ctx) => {
    if (body.role === "CLIENT_VIEWER" && (body.viewTag === null || body.viewTag === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["viewTag"],
        message: "Client Viewer needs a site tag",
      });
    }
    if (body.role !== undefined && body.role !== "CLIENT_VIEWER" && body.viewTag) {
      ctx.addIssue({
        code: "custom",
        path: ["viewTag"],
        message: "Only Client Viewer uses a site tag",
      });
    }
  });

export const AccountInfo = z.object({
  user: z.object({
    id,
    email: z.string(),
    name: z.string().nullable(),
    role: Role,
    viewTag: z.string().nullable(),
    avatarVersion: z.number().int().nonnegative().default(0),
  }),
  twoFactorEnabled: z.boolean(),
  sessions: z.array(SessionSummary),
  passkeys: z.array(PasskeyView),
});
export type AccountInfo = z.infer<typeof AccountInfo>;
export const UpdateAccountRequest = z.object({ name: name.nullable() });

export const Ok = z.object({ ok: z.literal(true) });

// ---- Settings ---------------------------------------------------------------------------

export const IpRule = z.object({
  cidr: z.string().trim().max(64),
  label: z.string().trim().max(80).default(""),
});
export const IpAllowlistSetting = z.object({
  enabled: z.boolean(),
  entries: z.array(IpRule).max(100),
});
export type IpAllowlistSetting = z.infer<typeof IpAllowlistSetting>;

export const Integration = z.object({
  key: z.string(),
  name: z.string(),
  status: z.enum(["configured", "not_configured", "planned"]),
  note: z.string(),
});

export const SettingsView = z.object({
  /**
   * True for Ulix Digital (A199): the IP allowlist and the integrations are hub-wide and only
   * Ulix sees or changes them. A company sees only its own retention, health-check and
   * notification settings.
   */
  platform: z.boolean(),
  ipAllowlist: IpAllowlistSetting,
  /** ALLOWED_IPS from the server environment: always allowed, edited only on the server. */
  envAllowedIps: z.array(z.string()),
  currentIp: z.string().nullable(),
  policy: z.object({
    idleMinutes: z.number(),
    absoluteHours: z.number(),
    lockAfterFailures: z.number(),
    lockMinutes: z.number(),
  }),
  /** Quick-snapshot retention in days (spec §6.5); Admins may change it. */
  snapshotRetentionDays: z.number().int().min(1).max(90),
  /** Health-check paths and threshold (spec §6.6); Admins may change it. */
  healthCheck: z.object({
    extraPaths: z.array(z.string()),
    thresholdMs: z.number().int(),
    checkErrorLog: z.boolean(),
    checkWpAdmin: z.boolean(),
  }),
  /** Which events go to email / Jira (spec §6.8 / screen 19); in-app is always on. */
  notificationPrefs: NotificationPrefs,
  integrations: z.array(Integration),
});
export type SettingsView = z.infer<typeof SettingsView>;

/** What the web proxy needs to enforce the allowlist (internal network only). */
export const AllowlistPolicy = z.object({ enabled: z.boolean(), cidrs: z.array(z.string()) });

export const SecurityAlertView = z.object({
  id,
  kind: z.string(),
  createdAt: iso,
  ip: z.string().nullable(),
  user: z.object({ id, email: z.string() }).nullable(),
});
export const AlertList = z.object({ alerts: z.array(SecurityAlertView) });
export type SecurityAlertView = z.infer<typeof SecurityAlertView>;

// ---- Profile pictures ---------------------------------------------------------------------

/** Largest picture we store. The browser shrinks photos to a small square before uploading. */
export const AVATAR_MAX_BYTES = 256 * 1024;
export const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type AvatarType = (typeof AVATAR_TYPES)[number];

/**
 * Which image format these bytes really are, from their first bytes (never from a file name or
 * the declared type). SVG and everything else is refused: only formats that can't carry script.
 */
export function sniffAvatarType(bytes: Uint8Array): AvatarType | null {
  const b = (i: number) => bytes[i] ?? -1;
  if (
    bytes.length > 8 &&
    b(0) === 0x89 &&
    b(1) === 0x50 &&
    b(2) === 0x4e &&
    b(3) === 0x47 &&
    b(4) === 0x0d &&
    b(5) === 0x0a &&
    b(6) === 0x1a &&
    b(7) === 0x0a
  )
    return "image/png";
  if (bytes.length > 3 && b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return "image/jpeg";
  if (
    bytes.length > 12 &&
    b(0) === 0x52 && // R
    b(1) === 0x49 && // I
    b(2) === 0x46 && // F
    b(3) === 0x46 && // F
    b(8) === 0x57 && // W
    b(9) === 0x45 && // E
    b(10) === 0x42 && // B
    b(11) === 0x50 // P
  )
    return "image/webp";
  return null;
}
