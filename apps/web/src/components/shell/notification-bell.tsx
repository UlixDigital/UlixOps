"use client";
// Top-bar bell + popups for unread notifications (A158). Polls quietly (the poll never extends
// the idle timeout) and marks a notification "seen" only when the user actually looks: opening
// the bell, clicking a popup, or visiting the Notifications page. A popup that appears on an
// unattended screen is not counted as seen.
import { NotificationList, NOTIFICATION_EVENT_LABELS } from "@ulixops/shared";
import { AlertTriangle, Bell, CircleAlert, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { markReadAction, markSeenAction } from "@/app/(app)/notifications/actions";
import { AlertStatusBadge, SEVERITY_BADGE } from "@/components/alert-status";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { announceUnread } from "./unread";

const POLL_MS = 30_000;
const MAX_POPUPS = 3;
/** Warnings fade after this; critical popups stay until the user acts. */
const WARNING_POPUP_MS = 12_000;

/** Where a notification lives on the Notifications page: issues on the first tab, updates on the second. */
function notificationHref(n: { id: string; alert?: { actionable: boolean } | null }): string {
  return `/notifications${n.alert?.actionable ? "" : "?tab=updates"}#n-${n.id}`;
}

export function NotificationBell({ initial }: { initial: NotificationList | null }) {
  const [data, setData] = useState<NotificationList | null>(initial);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const root = useRef<HTMLDivElement>(null);
  const stopped = useRef(false);
  // Alerts already waiting when the page loaded live in the bell (with their count); only ones
  // that arrive while someone is working pop up. Otherwise every reload would stack old
  // warnings over the page.
  const [known] = useState<Set<string>>(
    () => new Set((initial?.notifications ?? []).map((n) => n.id)),
  );

  // A navigation re-renders the layout with fresh server data.
  useEffect(() => setData(initial), [initial]);

  const poll = useCallback(async () => {
    if (stopped.current) return;
    try {
      const res = await fetch("/notifications/feed", { cache: "no-store" });
      if (res.status === 401) {
        stopped.current = true; // signed out or expired: the next navigation shows the login
        return;
      }
      if (!res.ok) return;
      const parsed = NotificationList.safeParse(await res.json());
      if (parsed.success) setData(parsed.data);
    } catch {
      // offline: try again next tick
    }
  }, []);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void poll();
    };
    const id = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [poll]);

  const items = data?.notifications ?? [];
  const unread = data?.unreadCount ?? 0;
  useEffect(() => announceUnread(unread), [unread]);

  const seen = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    const at = new Date().toISOString();
    setData((d) =>
      d
        ? {
            ...d,
            notifications: d.notifications.map((n) =>
              ids.includes(n.id) && !n.seenAt ? { ...n, seenAt: at } : n,
            ),
          }
        : d,
    );
    void markSeenAction(ids);
  }, []);

  // Opening the bell = the user looked at everything listed in it.
  useEffect(() => {
    if (!open) return;
    seen(items.filter((n) => !n.seenAt).map((n) => n.id));
    const onClick = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
    // Only when the panel opens, not on every poll while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const fresh = items.filter(
    (n) => !n.seenAt && n.severity !== "info" && !hidden.has(n.id) && !known.has(n.id),
  );
  const popups = open ? [] : fresh.slice(0, MAX_POPUPS);
  const morePopups = fresh.length - popups.length;

  // Warnings fade on their own (still unseen); critical ones wait for the user.
  useEffect(() => {
    const timers = popups
      .filter((n) => n.severity === "warning")
      .map((n) =>
        window.setTimeout(() => setHidden((h) => new Set(h).add(n.id)), WARNING_POPUP_MS),
      );
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [popups.map((n) => n.id).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const form = (values: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(values)) f.set(k, v);
    return f;
  };

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={unread ? `Notifications: ${unread} unread` : "Notifications"}
        className="relative mr-2 inline-flex size-10 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
      >
        <Bell aria-hidden className="size-4" />
        {unread > 0 && (
          <span className="absolute -top-1.5 -right-2 min-w-5 rounded-full bg-destructive px-1.5 text-center text-[10px] leading-5 ring-2 ring-background font-semibold text-background">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Unread notifications"
          className="fixed inset-x-3 top-16 z-50 glass-bar rounded-2xl border text-popover-foreground shadow-lg sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:mt-2 sm:w-[26rem]"
        >
          <div className="flex items-center justify-between border-b px-3 py-2">
            <p className="text-sm font-medium">
              {unread ? `${unread} unread` : "You're all caught up"}
            </p>
            <Link
              href="/notifications"
              onClick={() => setOpen(false)}
              className="text-xs font-medium text-link hover:underline"
            >
              View all
            </Link>
          </div>
          {items.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              New alerts show up here and pop up in the corner.
            </p>
          ) : (
            <ul className="max-h-[min(28rem,calc(100dvh-14rem))] divide-y overflow-x-hidden overflow-y-auto overscroll-contain">
              {items.map((n) => (
                <li key={n.id} className="min-w-0">
                  <Link
                    href={notificationHref(n)}
                    onClick={() => {
                      void markReadAction({}, form({ id: n.id }));
                      setOpen(false);
                    }}
                    className="grid min-w-0 gap-1.5 px-3 py-2.5 transition-colors duration-150 hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none"
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      <span
                        className={cn(
                          "mt-0.5 shrink-0 rounded px-1 text-[10px] font-semibold uppercase",
                          SEVERITY_BADGE[n.severity],
                        )}
                      >
                        {n.severity}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium" title={n.title}>
                          {n.title}
                        </p>
                        <p className="line-clamp-2 text-xs break-words text-muted-foreground">
                          {n.body}
                        </p>
                      </div>
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-2 pl-1">
                      <span className="text-[11px] text-muted-foreground">
                        {timeAgo(n.createdAt)}
                      </span>
                      {n.alert?.actionable && <AlertStatusBadge status={n.alert.status} />}
                      {n.alert?.actionable && n.alert.occurrences > 1 && (
                        <span className="text-[11px] text-muted-foreground">
                          reported {n.alert.occurrences}×
                        </span>
                      )}
                      {n.alert?.jiraKey && (
                        <span className="text-[11px] text-muted-foreground">
                          Jira {n.alert.jiraKey}
                        </span>
                      )}
                      {n.alert?.ownerName && n.alert.status === "ACKNOWLEDGED" && (
                        <span className="text-[11px] text-muted-foreground">
                          {n.alert.ownerIsMe ? "you're on it" : `${n.alert.ownerName} is on it`}
                        </span>
                      )}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <div className="border-t px-3 py-2 text-[11px] text-muted-foreground">
            Click a notification to open it. Issues are handled in Alert follow-up.
          </div>
        </div>
      )}

      {popups.length > 0 && (
        <div
          aria-live="assertive"
          className="fixed inset-x-3 top-16 z-40 grid gap-2 sm:inset-x-auto sm:right-4 sm:w-[24rem]"
        >
          {popups.map((n) => {
            const Icon = n.severity === "critical" ? CircleAlert : AlertTriangle;
            return (
              <div
                key={n.id}
                role="alert"
                className={cn(
                  "rounded-lg border bg-popover p-3 text-popover-foreground shadow-sm transition-opacity duration-150",
                  n.severity === "critical" ? "border-destructive/40" : "border-warning/40",
                )}
              >
                <div className="flex items-start gap-2">
                  <Icon
                    aria-hidden
                    className={cn(
                      "mt-0.5 size-4 shrink-0",
                      n.severity === "critical" ? "text-destructive" : "text-warning",
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{n.title}</p>
                    <p className="line-clamp-2 text-xs break-words text-muted-foreground">
                      {n.body}
                    </p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {NOTIFICATION_EVENT_LABELS[n.kind]} · {timeAgo(n.createdAt)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      seen([n.id]);
                      setHidden((h) => new Set(h).add(n.id));
                    }}
                    aria-label={`Dismiss: ${n.title}`}
                    className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <X aria-hidden className="size-3.5" />
                  </button>
                </div>
                <div className="mt-2 flex justify-end gap-2">
                  <Link
                    href={notificationHref(n)}
                    onClick={() => seen([n.id])}
                    className="rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-accent"
                  >
                    View
                  </Link>
                </div>
              </div>
            );
          })}
          {morePopups > 0 && (
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="justify-self-end rounded-md border bg-popover px-2.5 py-1 text-xs font-medium shadow-sm hover:bg-accent"
            >
              +{morePopups} more unseen
            </button>
          )}
        </div>
      )}
    </div>
  );
}
