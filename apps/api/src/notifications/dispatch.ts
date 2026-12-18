// Fan-out: in-app row per recipient, then email / a Jira task per Admin prefs (agent decision A85–A87).
import {
  NOTIFICATION_EVENT_LABELS,
  type NotificationEvent,
  type NotificationSeverity,
} from "@ulixops/shared";
import { raiseAlertQuietly } from "../alerts/followup";
import { buildTicketText } from "../alerts/jira-text";
import type { Db } from "../db";
import type { Prisma } from "../generated/prisma/client";
import { orgOfSites, platformOrgId } from "../orgs/platform";
import { emailLogoAttachment, renderEmail } from "../mail/template";
import { channelReady, type JiraTasks, type Mailer } from "./channels";
import { readNotificationPrefs } from "./prefs";

export interface NotifyInput {
  kind: NotificationEvent;
  title: string;
  body: string;
  severity: NotificationSeverity;
  siteIds?: string[];
  /** When set, only these users get an in-app row (and email if they are Admins). */
  recipientUserIds?: string[];
  meta?: Record<string, unknown>;
  /**
   * Narrows which earlier alert a repeat or an all-clear belongs to inside the same sites
   * (e.g. the environment id), see A158.
   */
  scope?: string;
  /**
   * The company this is about; default: the sites' org, else the platform org. Only that
   * org's users receive it (A199).
   */
  orgId?: string;
  /**
   * Force (true) or rule out (false) "this is only about a staging environment". Default: true
   * when `scope` is the id of a staging environment. Staging events are information only (A240).
   */
  staging?: boolean;
}

export interface NotifyDeps {
  db: Db;
  now: () => Date;
  mailer: Mailer | null;
  jira: JiraTasks | null;
  /** Absolute hub URL for deep links in email and Jira text. */
  publicUrl: string;
}

/**
 * Active Admin user ids of one company (notifications that go to "the team"). Without orgId:
 * the platform org's Admins (A199), never every company's.
 */
export async function adminUserIds(db: Db, orgId?: string): Promise<string[]> {
  const org = orgId ?? (await platformOrgId(db));
  const rows = await db.user.findMany({
    where: { orgId: org, role: { in: ["SUPER_ADMIN", "OWNER", "ADMIN"] }, active: true },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/** Drop Client Viewers (no notification inbox, A178) and users of other companies (A199). */
async function deliverableUserIds(db: Db, orgId: string, userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows = await db.user.findMany({
    where: {
      id: { in: [...new Set(userIds)] },
      orgId,
      active: true,
      role: { not: "CLIENT_VIEWER" },
    },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

async function emailsOf(db: Db, userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows = await db.user.findMany({
    where: { id: { in: userIds }, active: true, role: { not: "CLIENT_VIEWER" } },
    select: { email: true },
  });
  return rows.map((r) => r.email);
}

/** True when the alert scope is the id of a staging environment (A240). */
async function isStagingScope(db: Db, scope: string | undefined): Promise<boolean> {
  if (!scope) return false;
  const env = await db.siteEnvironment.findFirst({
    where: { id: scope, kind: "STAGING" },
    select: { id: true },
  });
  return env !== null;
}

/**
 * Writes in-app notifications and optionally emails Admins / opens a Jira task.
 * Never throws to the caller — channel failures are logged only.
 */
export async function notify(deps: NotifyDeps, input: NotifyInput): Promise<void> {
  const { db, now } = deps;
  try {
    const siteIds = input.siteIds ?? [];
    const orgId = input.orgId ?? (await orgOfSites(db, siteIds));
    const candidates =
      input.recipientUserIds && input.recipientUserIds.length > 0
        ? [...new Set(input.recipientUserIds)]
        : await adminUserIds(db, orgId);
    const recipients = await deliverableUserIds(db, orgId, candidates);
    if (recipients.length === 0) return;

    const at = now();
    const staging = input.staging ?? (await isStagingScope(db, input.scope));
    const { id: alertId, quiet } = await raiseAlertQuietly(
      db,
      {
        orgId,
        kind: input.kind,
        title: input.title,
        body: input.body,
        severity: input.severity,
        siteIds,
        scope: input.scope ?? null,
        staging,
      },
      at,
    );
    // The problem already has an open Jira task (A239): it is counted on the alert and shown
    // under that task, but not announced again.
    if (quiet) return;
    await db.notification.createMany({
      data: recipients.map((userId) => ({
        kind: input.kind,
        title: input.title.slice(0, 200),
        body: input.body.slice(0, 2000),
        severity: input.severity,
        userId,
        siteIds,
        alertId,
        ...(input.meta ? { meta: input.meta as Prisma.InputJsonValue } : {}),
        createdAt: at,
      })),
    });

    const prefs = await readNotificationPrefs(db, orgId);
    const label = NOTIFICATION_EVENT_LABELS[input.kind] ?? input.kind;
    const link = `${deps.publicUrl.replace(/\/$/, "")}/notifications`;

    if (
      deps.mailer &&
      prefs.email.enabled &&
      prefs.email.events[input.kind] !== false &&
      (await channelReady(deps.mailer))
    ) {
      try {
        const to = await emailsOf(db, recipients);
        if (to.length > 0) {
          const mail = renderEmail({
            preheader: input.title,
            eyebrow: label,
            title: input.title,
            tone: input.severity,
            toneLabel:
              input.severity === "critical"
                ? "Critical"
                : input.severity === "warning"
                  ? "Warning"
                  : "Info",
            paragraphs: input.body.split(/\n{2,}/),
            button: { label: "Open in UlixOps", url: link },
            footnote: "You received this because you are an Admin in UlixOps.",
          });
          await deps.mailer.send({
            to,
            subject: `[UlixOps] ${label}`,
            text: mail.text,
            html: mail.html,
            attachments: [emailLogoAttachment()],
          });
        }
      } catch (error) {
        console.error(
          `notifications: email failed: ${error instanceof Error ? error.name : "unknown"}`,
        );
      }
    }

    // One Jira task per alert that needs action (repeats of the same alert reuse it), only for
    // Ulix Digital's own events: the one Jira project is not shared with other companies (A199).
    if (
      deps.jira &&
      prefs.jira.enabled &&
      prefs.jira.events[input.kind] !== false &&
      orgId === (await platformOrgId(db)) &&
      (await channelReady(deps.jira))
    ) {
      try {
        const alert = await db.alert.findUnique({
          where: { id: alertId },
          select: { actionable: true, jiraKey: true },
        });
        if (alert?.actionable && !alert.jiraKey) {
          const key = await deps.jira.create(
            await buildTicketText(
              db,
              {
                id: alertId,
                kind: input.kind,
                title: input.title,
                body: input.body,
                severity: input.severity,
                siteIds,
              },
              deps.publicUrl,
            ),
          );
          await db.alert.update({ where: { id: alertId }, data: { jiraKey: key } });
        }
      } catch (error) {
        console.error(
          `notifications: Jira failed: ${error instanceof Error ? error.message.slice(0, 80) : "unknown"}`,
        );
      }
    }
  } catch (error) {
    console.error(
      `notifications: dispatch failed: ${error instanceof Error ? error.name : "unknown"}`,
    );
  }
}
