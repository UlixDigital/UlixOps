"use server";
// Integration API keys (A133). The value goes straight to the API in the request body; it is
// never returned, logged, put in a flash message, or rendered back into the page.
import {
  ApiKeyName,
  ApiKeyValue,
  JIRA_CONFIG_REF,
  JiraConfig,
  RecordId,
  SMTP_CONFIG_REF,
  SmtpConfig,
  WPENGINE_CONFIG_REF,
  WpEngineConfig,
} from "@ulixops/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/components/action-form";
import { apiSend } from "@/lib/api";
import { apiAuth } from "@/lib/auth";
import { setFlash } from "@/lib/flash";
import { errorMessage } from "@/lib/messages";

const PAGE = "/settings/credentials";

function keyName(form: FormData): string | null {
  const parsed = ApiKeyName.safeParse(form.get("name"));
  return parsed.success ? parsed.data.toLowerCase() : null;
}

export async function requestApiKeyAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const name = keyName(form);
  if (!name) return { error: "Unknown key." };
  const res = await apiSend(
    "POST",
    `/credentials/api-keys/${name}/request`,
    {},
    z.object({ id: RecordId, selfApproved: z.boolean().optional() }),
    await apiAuth(),
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  await setFlash(
    res.data.selfApproved
      ? "Self-approved (the other Admins were notified). Paste the key below."
      : "Request sent. Another Admin must approve it on the Approvals page.",
  );
  revalidatePath(PAGE);
  return {};
}

export async function cancelApiKeyRequestAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const name = keyName(form);
  if (!name) return { error: "Unknown key." };
  const res = await apiSend(
    "DELETE",
    `/credentials/api-keys/${name}/request`,
    undefined,
    z.object({ ok: z.literal(true) }),
    await apiAuth(),
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  await setFlash("Request canceled. Nothing was saved, and the vault is unchanged.");
  revalidatePath(PAGE);
  revalidatePath("/approvals");
  return {};
}

export async function saveApiKeyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const name = keyName(form);
  const approvalId = RecordId.safeParse(form.get("approvalId"));
  if (!name || !approvalId.success) return { error: "This form is out of date. Refresh the page." };
  const value = ApiKeyValue.safeParse(form.get("value"));
  if (!value.success) return { error: errorMessage("invalid_key") };
  const res = await apiSend(
    "PUT",
    `/credentials/api-keys/${name}`,
    { approvalId: approvalId.data, value: value.data },
    z.object({ setAt: z.iso.datetime() }),
    await apiAuth(),
    { timeoutMs: 30_000 },
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  await setFlash("Key saved in the vault. The vulnerability feed sync starts now.");
  revalidatePath(PAGE);
  revalidatePath("/security");
  return {};
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * Jira, Email and WP Engine (A217): the boxes become one JSON value, checked here and again in
 * the API and the runner, and go to the vault like an API key. Error messages never repeat
 * what was typed.
 */
export async function saveIntegrationAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const name = ApiKeyName.safeParse(form.get("name"));
  const approvalId = RecordId.safeParse(form.get("approvalId"));
  if (!name.success || !approvalId.success)
    return { error: "This form is out of date. Refresh the page." };

  let config: unknown;
  let label: string;
  if (name.data === JIRA_CONFIG_REF) {
    label = "Jira";
    config = JiraConfig.safeParse({
      baseUrl: text(form, "baseUrl"),
      email: text(form, "email"),
      apiToken: text(form, "apiToken"),
      projectKey: text(form, "projectKey"),
      issueType: text(form, "issueType") || "Task",
    });
  } else if (name.data === SMTP_CONFIG_REF) {
    label = "Email";
    config = SmtpConfig.safeParse({
      host: text(form, "host"),
      port: text(form, "port"),
      secure: form.get("secure") === "on",
      username: text(form, "username"),
      password: text(form, "password"),
      from: text(form, "from"),
    });
  } else if (name.data === WPENGINE_CONFIG_REF) {
    label = "WP Engine";
    config = WpEngineConfig.safeParse({
      apiUser: text(form, "apiUser"),
      apiPassword: text(form, "apiPassword"),
    });
  } else {
    return { error: "Unknown integration." };
  }
  const parsed = config as {
    success: boolean;
    data?: unknown;
    error?: { issues: { path: PropertyKey[] }[] };
  };
  if (!parsed.success) {
    const first = parsed.error?.issues[0]?.path[0];
    return {
      error: `Check the ${label} details${typeof first === "string" ? `: "${first}" isn't valid` : ""}.`,
    };
  }
  const res = await apiSend(
    "PUT",
    `/credentials/api-keys/${name.data.toLowerCase()}`,
    { approvalId: approvalId.data, value: JSON.stringify(parsed.data) },
    z.object({ setAt: z.iso.datetime() }),
    await apiAuth(),
    { timeoutMs: 30_000 },
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  await setFlash(`${label} saved in the vault.`);
  revalidatePath(PAGE);
  revalidatePath("/settings");
  return {};
}
