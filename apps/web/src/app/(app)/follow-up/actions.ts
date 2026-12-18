"use server";
import { LinkJiraRequest, RecordId, VerifyAlertRequest } from "@ulixops/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/components/action-form";
import { apiSend } from "@/lib/api";
import { apiAuth } from "@/lib/auth";
import { jiraNotice } from "@/lib/jira-notice";
import { errorMessage } from "@/lib/messages";

const Ok = z.object({ ok: z.literal(true) });

/** Super Admin: confirm or reject a reported fix, or reopen a closed alert (A158). */
export async function verifyAlertAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = RecordId.safeParse(String(form.get("alertId") ?? ""));
  if (!id.success) return { error: "That alert was not found." };
  const body = VerifyAlertRequest.safeParse({
    outcome: form.get("outcome"),
    note: String(form.get("note") ?? ""),
  });
  if (!body.success) return { error: "Add a short note (at least 3 characters) for the record." };
  const res = await apiSend(
    "POST",
    `/alert-tracking/${id.data}/verify`,
    body.data,
    Ok,
    await apiAuth(),
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  revalidatePath("/follow-up");
  revalidatePath(`/follow-up/${id.data}`);
  revalidatePath("/notifications");
  return {};
}

const JiraAssign = z.enum(["assigned", "no_match", "failed", "none"]);

/** Opens the alert's Jira task when it has none (A231). Never a second one. */
export async function createJiraTicketAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = RecordId.safeParse(String(form.get("alertId") ?? ""));
  if (!id.success) return { error: "That alert was not found." };
  const res = await apiSend(
    "POST",
    `/alert-tracking/${id.data}/jira`,
    {},
    z.object({
      ok: z.literal(true),
      key: z.string(),
      created: z.boolean(),
      assign: JiraAssign,
    }),
    await apiAuth(),
    { timeoutMs: 60_000 },
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  revalidatePath("/follow-up");
  revalidatePath(`/follow-up/${id.data}`);
  return { notice: jiraNotice(res.data.key, res.data.created, res.data.assign) };
}

/** Links a ticket that already exists in Jira to this alert (A228). */
export async function linkJiraTicketAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = RecordId.safeParse(String(form.get("alertId") ?? ""));
  const body = LinkJiraRequest.safeParse({
    key: String(form.get("key") ?? "")
      .trim()
      .toUpperCase(),
  });
  if (!id.success) return { error: "That alert was not found." };
  if (!body.success) return { error: "Enter a Jira key such as ULXS-1385." };
  const res = await apiSend(
    "POST",
    `/alert-tracking/${id.data}/jira/link`,
    body.data,
    Ok,
    await apiAuth(),
    { timeoutMs: 60_000 },
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  revalidatePath("/follow-up");
  revalidatePath(`/follow-up/${id.data}`);
  return { notice: `Linked ${body.data.key}. Its status was read from Jira.` };
}

/** Reads the alert's Jira task now. */
export async function refreshJiraAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = RecordId.safeParse(String(form.get("alertId") ?? ""));
  if (!id.success) return { error: "That alert was not found." };
  const res = await apiSend(
    "POST",
    `/alert-tracking/${id.data}/jira/refresh`,
    {},
    Ok,
    await apiAuth(),
    { timeoutMs: 60_000 },
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  revalidatePath("/follow-up");
  revalidatePath(`/follow-up/${id.data}`);
  return {};
}
