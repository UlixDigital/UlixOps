// Spec screen 19: in-app alert centre.
import {
  ALERT_RESOLUTION_LABELS,
  FIX_ACTION_LABELS,
  isClientViewer,
  NotificationList,
  NOTIFICATION_EVENT_LABELS,
  type NotificationEvent,
  type NotificationView,
  canUser,
} from "@ulixops/shared";
import Link from "next/link";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { formatUtc, timeAgo } from "@/lib/format";
import { AlertStatusBadge, SEVERITY_BADGE } from "@/components/alert-status";
import { cn } from "@/lib/utils";
import { MarkAllRead, MarkReadButton } from "./actions-ui";
import { MarkSeenOnView } from "./followup-ui";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Notifications · UlixOps" };

/** Who has it and what was done, in one line under the notification. */
function FollowupLine({ n }: { n: NotificationView }) {
  const a = n.alert;
  if (!a?.actionable) return null;
  const parts: string[] = [];
  if (a.jiraKey) parts.push(`Jira task ${a.jiraKey} open`);
  if (a.occurrences > 1) parts.push(`reported ${a.occurrences} times`);
  if (a.status === "ACKNOWLEDGED" && a.ownerName)
    parts.push(a.ownerIsMe ? "you're on it" : `${a.ownerName} is on it`);
  if ((a.status === "RESOLVED" || a.status === "VERIFIED") && a.resolvedByName)
    parts.push(
      `${a.resolution ? ALERT_RESOLUTION_LABELS[a.resolution] : "Fixed"} by ${a.resolvedByName}${a.fixAction ? `: ${FIX_ACTION_LABELS[a.fixAction].toLowerCase()}` : ""}`,
    );
  else if (a.status === "VERIFIED") parts.push("Fixed · confirmed by UlixOps");
  else if (a.status === "AUTO_CLEARED") parts.push("Cleared by system · problem went away");
  if (a.status === "RESOLVED")
    parts.push(a.autoVerify ? "UlixOps re-checks it" : "waiting for a Super Admin to confirm");
  return (
    <div className="mt-1 grid gap-1">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <AlertStatusBadge status={a.status} />
        {parts.length > 0 && <span>{parts.join(" · ")}</span>}
      </div>
      {a.resolutionNote && (a.status === "RESOLVED" || a.status === "VERIFIED") && (
        <p className="text-xs whitespace-pre-line text-muted-foreground">“{a.resolutionNote}”</p>
      )}
      {a.status === "OPEN" && a.lastRejectNote && (
        <p className="text-xs text-destructive">
          Previous fix didn&apos;t hold: {a.lastRejectNote}
        </p>
      )}
    </div>
  );
}

/**
 * Issues are handled on Alert follow-up (take it, report the fix, Jira), not here: this page
 * only points there. Approvals open the Approvals page.
 */
function IssueLink({ n, canTrack }: { n: NotificationView; canTrack: boolean }) {
  const a = n.alert;
  if (!a?.actionable) return null;
  if (n.kind === "approval.requested" && (a.status === "OPEN" || a.status === "ACKNOWLEDGED"))
    return (
      <Link href="/approvals" className={buttonVariants({ variant: "outline", size: "sm" })}>
        Decide
      </Link>
    );
  if (!canTrack) return null;
  return (
    <Link
      href={`/follow-up/${a.id}`}
      className={buttonVariants({ variant: "outline", size: "sm" })}
    >
      Open in Alert follow-up
    </Link>
  );
}

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { user } = await requireSession();
  if (!canUser(user, "notifications.view") || isClientViewer(user.role))
    return <NoAccess role={user.role} what="notifications" />;
  const res = await apiGet("/notifications?limit=50", NotificationList, await apiAuth());
  if (!res.ok)
    return <Notice tone="error">Notifications couldn&apos;t be loaded. Refresh the page.</Notice>;
  const { notifications, unreadCount } = res.data;
  const unseen = notifications.filter((n) => !n.seenAt).map((n) => n.id);
  const canTrack = canUser(user, "alerts.track");
  const isIssue = (n: NotificationView) => n.alert?.actionable === true;
  const issues = notifications.filter(isIssue);
  const updates = notifications.filter((n) => !isIssue(n));
  const tab = (await searchParams).tab === "updates" ? "updates" : "issues";
  const shown = tab === "issues" ? issues : updates;
  const unreadIn = (list: NotificationView[]) => list.filter((n) => !n.readAt).length;
  const tabs = [
    { key: "issues", label: "Issues", count: issues.length, unread: unreadIn(issues) },
    { key: "updates", label: "Updates", count: updates.length, unread: unreadIn(updates) },
  ] as const;

  return (
    <div className="grid gap-6">
      <MarkSeenOnView ids={unseen} />
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Notifications</h1>
          <p className="text-sm text-muted-foreground">
            {unreadCount === 0
              ? "In-app alerts for deployments, approvals and security events."
              : `${unreadCount} unread`}
          </p>
        </div>
        {unreadCount > 0 && <MarkAllRead />}
      </div>

      <nav aria-label="Notification type" className="flex flex-wrap items-center gap-2">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={t.key === "issues" ? "/notifications" : "/notifications?tab=updates"}
            aria-current={t.key === tab ? "page" : undefined}
            className={buttonVariants({
              variant: t.key === tab ? "default" : "outline",
              size: "sm",
            })}
          >
            {t.label}
            <span className="tabular-nums opacity-80">
              {t.count}
              {t.unread > 0 ? ` · ${t.unread} unread` : ""}
            </span>
          </Link>
        ))}
        <span className="text-xs text-muted-foreground">
          {tab === "issues"
            ? "Problems that need someone to act. Handle them in Alert follow-up."
            : "Information only: nothing to do."}
        </span>
      </nav>

      {shown.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {tab === "issues" ? "No issues" : "No updates"}
            </CardTitle>
            <CardDescription>
              {tab === "issues"
                ? "Problems that need action will show up here."
                : "Deployments, recoveries and other information will show up here."}{" "}
              Admins can choose which events also go to email and Jira in Settings.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <ul className="divide-y rounded-lg border">
          {shown.map((n) => (
            <li
              key={n.id}
              id={`n-${n.id}`}
              className={cn("grid scroll-mt-20 gap-1 px-4 py-3", !n.readAt && "bg-primary/5")}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{n.title}</p>
                  <p className="text-sm break-words whitespace-pre-line text-muted-foreground">
                    {n.body}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {NOTIFICATION_EVENT_LABELS[n.kind as NotificationEvent] ?? n.kind} ·{" "}
                    <span title={formatUtc(n.createdAt)}>{timeAgo(n.createdAt)}</span>
                  </p>
                  <FollowupLine n={n} />
                </div>
                <div className="flex flex-wrap items-start gap-2">
                  <span
                    className={cn(
                      "rounded-md px-1.5 py-0.5 text-xs font-medium",
                      "mt-1.5",
                      SEVERITY_BADGE[n.severity] ?? SEVERITY_BADGE.info,
                    )}
                  >
                    {n.severity}
                  </span>
                  <IssueLink n={n} canTrack={canTrack} />
                  {!n.readAt && <MarkReadButton id={n.id} />}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
