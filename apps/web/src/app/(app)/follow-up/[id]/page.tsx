// One alert's follow-up (A158): steps with timings, the Jira ticket and its comments, who saw it,
// and the Super Admin's confirm / reject.
import { AlertDetail, NOTIFICATION_EVENT_LABELS, RecordId, canUser } from "@ulixops/shared";
import { Check, ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AlertStatusBadge, formatDuration, SEVERITY_BADGE } from "@/components/alert-status";
import { NoAccess } from "@/components/no-access";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { ROLE_LABELS, formatUtc, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ActionForm } from "@/components/action-form";
import { buttonVariants } from "@/components/ui/button";
import { createJiraTicketAction, linkJiraTicketAction, refreshJiraAction } from "../actions";
import { VerifyForm } from "./verify-form";
import { BackLink } from "@/components/back-link";

export const metadata: Metadata = { title: "Alert follow-up · UlixOps" };

const since = (from: string, to: string | null) =>
  to ? formatDuration(Date.parse(to) - Date.parse(from)) : null;

export default async function AlertFollowUpPage({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireSession();
  if (!canUser(user, "alerts.track")) return <NoAccess role={user.role} what="alert follow-up" />;
  const id = RecordId.safeParse((await params).id);
  if (!id.success) notFound();
  const res = await apiGet(`/alert-tracking/${id.data}`, AlertDetail, await apiAuth());
  if (!res.ok) {
    if (res.error === "not_found") notFound();
    return <Notice tone="error">This alert couldn&apos;t be loaded. Refresh the page.</Notice>;
  }
  const { alert: a, recipients, events, jiraAvailable } = res.data;
  const jira = a.jira;
  const closed = a.status === "VERIFIED" || a.status === "AUTO_CLEARED" || a.status === "INFO";
  const firstFix = events.find((e) => e.type === "RESOLVED")?.createdAt ?? null;
  const confirmed = a.status === "VERIFIED" ? a.verifiedAt : null;

  const steps = a.actionable
    ? [
        { label: "Raised", at: a.firstRaisedAt, who: null as string | null },
        {
          label: "First seen",
          at: a.firstSeenAt,
          who: `${a.seenBy} of ${a.recipients} have seen it`,
        },
        { label: "Someone took it", at: a.acknowledgedAt, who: a.ownerName },
        { label: "Fix reported", at: a.resolvedAt ?? firstFix, who: a.resolvedByName },
        {
          label: a.status === "AUTO_CLEARED" ? "Cleared by system" : "Fix confirmed",
          at: a.status === "AUTO_CLEARED" ? a.closedAt : confirmed,
          who:
            a.status === "AUTO_CLEARED"
              ? "UlixOps saw the problem go away"
              : confirmed
                ? (a.verifiedByName ?? "UlixOps re-check")
                : null,
        },
      ]
    : [
        { label: "Sent", at: a.firstRaisedAt, who: null },
        {
          label: "First seen",
          at: a.firstSeenAt,
          who: `${a.seenBy} of ${a.recipients} have seen it`,
        },
      ];

  return (
    <div className="grid gap-6">
      <div className="grid gap-2">
        <BackLink href="/follow-up">Alert follow-up</BackLink>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              "rounded px-1.5 py-0.5 text-xs font-semibold uppercase",
              SEVERITY_BADGE[a.severity],
            )}
          >
            {a.severity}
          </span>
          <AlertStatusBadge status={a.status} />
          <span className="text-xs text-muted-foreground">{NOTIFICATION_EVENT_LABELS[a.kind]}</span>
        </div>
        <h1 className="text-xl font-semibold tracking-tight">{a.title}</h1>
        <p className="text-sm text-muted-foreground">
          {[
            a.siteNames.length ? a.siteNames.join(", ") : "Hub-wide",
            a.occurrences > 1
              ? `reported ${a.occurrences} times, last ${timeAgo(a.lastRaisedAt)}`
              : null,
            a.reopenCount > 0 ? `reopened ${a.reopenCount}×` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Steps</CardTitle>
          <CardDescription>Times are from when the alert was first raised.</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-4 sm:grid-cols-5">
            {steps.map((s, i) => {
              const done = Boolean(s.at);
              return (
                <li key={s.label} className="flex gap-3 sm:grid sm:gap-2">
                  <div className="flex items-center gap-2 sm:w-full">
                    <span
                      className={cn(
                        "inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium",
                        done
                          ? "border-primary bg-primary text-primary-foreground"
                          : "text-muted-foreground",
                      )}
                    >
                      {done ? <Check aria-hidden className="size-3.5" /> : i + 1}
                    </span>
                    {i < steps.length - 1 && (
                      <span
                        aria-hidden
                        className={cn(
                          "hidden h-px flex-1 sm:block",
                          done ? "bg-primary" : "bg-border",
                        )}
                      />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className={cn("text-sm font-medium", !done && "text-muted-foreground")}>
                      {s.label}
                    </p>
                    {s.at ? (
                      <p className="text-xs text-muted-foreground" title={formatUtc(s.at)}>
                        {i === 0 ? formatUtc(s.at) : `after ${since(a.firstRaisedAt, s.at)}`}
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">Not yet</p>
                    )}
                    {s.who && <p className="text-xs text-muted-foreground">{s.who}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
          {a.actionable && a.status === "RESOLVED" && (
            <div className="mt-5 grid gap-2 border-t pt-4">
              <p className="text-sm text-muted-foreground">
                {a.autoVerify
                  ? "UlixOps re-checks this kind of problem; you can also decide now."
                  : "A Super Admin confirms this fix."}
              </p>
              <VerifyForm alertId={a.id} mode="verify" />
            </div>
          )}
          {a.actionable && (a.status === "VERIFIED" || a.status === "AUTO_CLEARED") && (
            <details className="mt-5 rounded-md border px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium">
                Problem is back? Reopen it
              </summary>
              <div className="mt-3">
                <VerifyForm alertId={a.id} mode="reopen" />
              </div>
            </details>
          )}
        </CardContent>
      </Card>

      {a.actionable && (jira || (jiraAvailable && !closed)) && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Jira ticket</CardTitle>
            <CardDescription>
              {jira
                ? "UlixOps reads the ticket from Jira every few minutes. When it is moved to Done, the alert is completed and closed here too; nobody has to confirm it."
                : "This alert has no Jira ticket yet. Pressing “I'm on it” opens one and assigns it to you; you can also open it now."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {jira ? (
              <>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                  <dt className="text-muted-foreground">Ticket</dt>
                  <dd className="font-medium">{jira.key}</dd>
                  <dt className="text-muted-foreground">Status</dt>
                  <dd className={cn(jira.statusCategory === "done" && "text-success")}>
                    {jira.status ?? "Not read from Jira yet"}
                  </dd>
                  <dt className="text-muted-foreground">Assignee</dt>
                  <dd>{jira.assignee ?? "Nobody"}</dd>
                  <dt className="text-muted-foreground">Triggered</dt>
                  <dd>
                    {a.occurrences} {a.occurrences === 1 ? "time" : "times"}
                    {a.occurrences > 1 && (
                      <span className="text-muted-foreground">
                        {" "}
                        · last {timeAgo(a.lastRaisedAt)}, counted here and not announced again
                      </span>
                    )}
                  </dd>
                  <dt className="text-muted-foreground">Updated in Jira</dt>
                  <dd title={formatUtc(jira.updatedAt)}>
                    {jira.updatedAt ? timeAgo(jira.updatedAt) : "—"}
                  </dd>
                  <dt className="text-muted-foreground">Last checked</dt>
                  <dd title={formatUtc(jira.syncedAt)}>
                    {jira.syncedAt ? timeAgo(jira.syncedAt) : "Not yet"}
                  </dd>
                </dl>
                {jira.assignNote === "no_match" && (
                  <Notice>
                    The ticket was created without an assignee: no Jira account has the email
                    address of the person who took this alert. Assign it in Jira.
                  </Notice>
                )}
                {jira.assignNote === "failed" && (
                  <Notice>
                    Jira refused to assign the ticket to the person who took this alert. Assign it
                    in Jira.
                  </Notice>
                )}
                <div className="flex flex-wrap items-start gap-2">
                  {jira.url ? (
                    <a
                      href={jira.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={buttonVariants({ size: "sm" })}
                    >
                      Open {jira.key} in Jira
                      <ExternalLink aria-hidden className="ml-1.5 size-3.5" />
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      The Jira address isn&apos;t available right now, so there is no link.
                    </p>
                  )}
                  <ActionForm
                    action={refreshJiraAction}
                    submitLabel="Refresh from Jira"
                    variant="outline"
                    pendingLabel="Reading Jira…"
                  >
                    <input type="hidden" name="alertId" value={a.id} />
                  </ActionForm>
                </div>
              </>
            ) : (
              <ActionForm
                action={createJiraTicketAction}
                submitLabel="Create Jira ticket"
                pendingLabel="Opening the Jira ticket…"
              >
                <input type="hidden" name="alertId" value={a.id} />
              </ActionForm>
            )}
            {!jira && (
              <div className="mt-4 grid gap-3 border-t pt-4">
                <p className="text-sm text-muted-foreground">
                  Already have a ticket in Jira for this? Link it instead: UlixOps reads it, and a
                  ticket already moved to Done fills in &ldquo;Fix reported&rdquo;.
                </p>
                {res.data.jiraSuggestions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-muted-foreground">Same alert on another site:</span>
                    {res.data.jiraSuggestions.map((key) => (
                      <ActionForm
                        key={key}
                        action={linkJiraTicketAction}
                        submitLabel={`Link ${key}`}
                        variant="outline"
                        pendingLabel="Reading Jira…"
                      >
                        <input type="hidden" name="alertId" value={a.id} />
                        <input type="hidden" name="key" value={key} />
                      </ActionForm>
                    ))}
                  </div>
                )}
                <ActionForm
                  action={linkJiraTicketAction}
                  submitLabel="Link ticket"
                  variant="outline"
                  pendingLabel="Reading Jira…"
                >
                  <input type="hidden" name="alertId" value={a.id} />
                  <div className="grid max-w-xs gap-1.5">
                    <Label htmlFor="jira-key">Jira key</Label>
                    <Input
                      id="jira-key"
                      name="key"
                      placeholder="ULXS-1385"
                      required
                      maxLength={30}
                      autoComplete="off"
                      spellCheck={false}
                      className="font-mono"
                    />
                  </div>
                </ActionForm>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {jira && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Comments in Jira ({res.data.jiraComments.length})
            </CardTitle>
            <CardDescription>
              What people wrote on {jira.key}, newest first. Read from Jira each time this page
              opens.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {(() => {
              const all = res.data.jiraComments;
              const groups = [
                {
                  key: "customer",
                  title: "Replies to the customer",
                  empty: "No reply has been sent to the customer.",
                  tone: "border-primary/40",
                  rows: all.filter((c) => c.visibility === "customer"),
                },
                {
                  key: "internal",
                  title: "Internal notes",
                  empty: "No internal notes.",
                  tone: "border-warning/40",
                  rows: all.filter((c) => c.visibility === "internal"),
                },
              ];
              const plain = all.filter((c) => c.visibility === "unknown");
              const list = (rows: typeof all, empty: string) =>
                rows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{empty}</p>
                ) : (
                  <ul className="grid grid-cols-[minmax(0,1fr)] gap-3">
                    {rows.map((c) => (
                      <li
                        key={c.id}
                        className="grid min-w-0 gap-1 rounded-md border bg-card px-4 py-3 text-sm"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="font-medium">{c.author}</span>
                          <span
                            className="text-xs text-muted-foreground"
                            title={formatUtc(c.createdAt)}
                          >
                            {timeAgo(c.createdAt)}
                          </span>
                        </div>
                        <p className="break-words whitespace-pre-wrap text-muted-foreground">
                          {c.text || "(no text)"}
                        </p>
                      </li>
                    ))}
                  </ul>
                );
              if (all.length === 0)
                return (
                  <p className="text-sm text-muted-foreground">No comments on the ticket yet.</p>
                );
              return (
                <div className="grid min-w-0 gap-5">
                  {plain.length > 0 && list(plain, "")}
                  {plain.length < all.length && (
                    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                      {groups.map((g) => (
                        <section
                          key={g.key}
                          aria-label={g.title}
                          className={cn(
                            "grid min-w-0 content-start gap-3 rounded-lg border-t-2 pt-3",
                            g.tone,
                          )}
                        >
                          <h3 className="flex items-center justify-between text-sm font-semibold">
                            {g.title}
                            <span className="text-xs font-normal text-muted-foreground">
                              {g.rows.length}
                            </span>
                          </h3>
                          {list(g.rows, g.empty)}
                        </section>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Who saw it</CardTitle>
          <CardDescription>
            &ldquo;Seen&rdquo; = they opened the bell, clicked the popup or opened Notifications. A
            popup on an unattended screen doesn&apos;t count.
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="py-2 pr-3 font-medium">Member</th>
                <th className="py-2 pr-3 font-medium">Sent</th>
                <th className="py-2 pr-3 font-medium">Seen</th>
                <th className="py-2 font-medium">Marked read</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {recipients.map((p) => (
                <tr key={p.userId}>
                  <td className="py-2 pr-3">
                    <p className="font-medium">{p.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {ROLE_LABELS[p.role as keyof typeof ROLE_LABELS] ?? p.role}
                    </p>
                  </td>
                  <td className="py-2 pr-3 text-xs" title={formatUtc(p.deliveredAt)}>
                    {timeAgo(p.deliveredAt)}
                  </td>
                  <td className="py-2 pr-3 text-xs" title={formatUtc(p.seenAt)}>
                    {p.seenAt ? (
                      `after ${since(p.deliveredAt, p.seenAt)}`
                    ) : (
                      <span className="font-medium text-destructive">Not seen</span>
                    )}
                  </td>
                  <td className="py-2 text-xs" title={formatUtc(p.readAt)}>
                    {p.readAt ? `after ${since(p.deliveredAt, p.readAt)}` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
