"use client";
import {
  NOTIFICATION_EVENT_LABELS,
  NOTIFICATION_EVENTS,
  type NotificationPrefs,
} from "@ulixops/shared";
import { useActionState } from "react";
import type { ActionState } from "@/components/action-form";
import { FormPendingOverlay, PendingSubmit } from "@/components/pending-ui";
import { saveNotificationPrefsAction } from "./notifications-actions";

export function NotificationsForm({
  prefs,
  configured,
}: {
  prefs: NotificationPrefs;
  configured: { email: boolean; jira: boolean };
}) {
  const [state, action] = useActionState<ActionState, FormData>(saveNotificationPrefsAction, {});

  return (
    <form action={action} className="grid gap-4">
      <FormPendingOverlay label="Saving notification settings…" />
      <input type="hidden" name="prefs" value={JSON.stringify(prefs)} />
      <div className="grid items-start gap-4 md:grid-cols-2">
        <fieldset className="grid content-start gap-2 rounded-lg border bg-muted/20 p-4">
          <legend className="px-1 text-sm font-medium">Email</legend>
          <p className="text-xs text-muted-foreground">
            {configured.email
              ? "The mail server is set up."
              : "Add the mail server under Settings → Credentials to send email."}
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="emailEnabled" defaultChecked={prefs.email.enabled} />
            Send email for selected events
          </label>
          <ul className="grid gap-1.5 rounded-md border p-3">
            {NOTIFICATION_EVENTS.map((event) => (
              <li key={`email-${event}`}>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    name={`email:${event}`}
                    defaultChecked={prefs.email.events[event] !== false}
                    className="mt-0.5"
                  />
                  <span>{NOTIFICATION_EVENT_LABELS[event]}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>

        <fieldset className="grid content-start gap-2 rounded-lg border bg-muted/20 p-4">
          <legend className="px-1 text-sm font-medium">Jira</legend>
          <p className="text-xs text-muted-foreground">
            {configured.jira
              ? "Jira is connected. One task is created per alert that needs action."
              : "Add Jira under Settings → Credentials to create tasks."}
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="jiraEnabled" defaultChecked={prefs.jira.enabled} />
            Create a Jira task for selected events
          </label>
          <ul className="grid gap-1.5 rounded-md border p-3">
            {NOTIFICATION_EVENTS.map((event) => (
              <li key={`jira-${event}`}>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    name={`jira:${event}`}
                    defaultChecked={prefs.jira.events[event] !== false}
                    className="mt-0.5"
                  />
                  <span>{NOTIFICATION_EVENT_LABELS[event]}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      </div>

      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <PendingSubmit pendingLabel="Saving…">Save notification settings</PendingSubmit>
    </form>
  );
}
