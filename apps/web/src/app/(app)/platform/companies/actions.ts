"use server";
// Companies console (A202). The API checks again that the caller is a Ulix Super Admin.
import { CompanyInviteLink, MAX_SITE_LIMIT, Ok, RecordId } from "@ulixops/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/components/action-form";
import { apiSend } from "@/lib/api";
import { apiAuth } from "@/lib/auth";
import { setFlash } from "@/lib/flash";
import { errorMessage } from "@/lib/messages";

const PATH = "/platform/companies";

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function companyId(form: FormData): string | null {
  const id = RecordId.safeParse(field(form, "companyId"));
  return id.success ? id.data : null;
}

async function done(message: string): Promise<ActionState> {
  await setFlash(message);
  revalidatePath(PATH);
  return {};
}

export async function inviteCompanyAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const companyName = field(form, "companyName");
  if (companyName.length < 2) return { error: "Enter the company's name." };
  const res = await apiSend(
    "POST",
    PATH,
    { companyName, email: field(form, "email") },
    CompanyInviteLink,
    await apiAuth(),
  );
  if (!res.ok) {
    return {
      error: res.error === "bad_request" ? "Enter a valid email address." : errorMessage(res.error),
    };
  }
  await setFlash(`Invited ${companyName}`);
  revalidatePath(PATH);
  return { link: res.data.registerLink };
}

export async function newInviteLinkAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = companyId(form);
  if (!id) return { error: errorMessage("not_found") };
  const res = await apiSend(
    "POST",
    `${PATH}/${id}/invite-link`,
    {},
    CompanyInviteLink,
    await apiAuth(),
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  revalidatePath(PATH);
  return { link: res.data.registerLink };
}

/** A locked-out company Owner (A230): resets their 2FA and returns a one-time password link. */
export async function ownerRecoveryAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = companyId(form);
  if (!id) return { error: errorMessage("not_found") };
  const res = await apiSend(
    "POST",
    `${PATH}/${id}/owner-recovery`,
    {},
    z.object({ setupLink: z.url(), expiresAt: z.string(), email: z.string() }),
    await apiAuth(),
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  revalidatePath(PATH);
  return { link: res.data.setupLink };
}

export async function setLimitAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = companyId(form);
  if (!id) return { error: errorMessage("not_found") };
  const siteLimit = Number(field(form, "siteLimit"));
  if (!Number.isInteger(siteLimit) || siteLimit < 1 || siteLimit > MAX_SITE_LIMIT)
    return { error: `Enter a whole number from 1 to ${MAX_SITE_LIMIT}.` };
  const res = await apiSend("PUT", `${PATH}/${id}/limit`, { siteLimit }, Ok, await apiAuth());
  if (!res.ok) return { error: errorMessage(res.error) };
  return done(`Site limit set to ${siteLimit} (custom plan)`);
}

export async function suspendCompanyAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = companyId(form);
  if (!id) return { error: errorMessage("not_found") };
  const res = await apiSend("POST", `${PATH}/${id}/suspend`, {}, Ok, await apiAuth());
  if (!res.ok) return { error: errorMessage(res.error) };
  return done("Company suspended. Its people were signed out and it is now read-only.");
}

export async function resumeCompanyAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = companyId(form);
  if (!id) return { error: errorMessage("not_found") };
  const res = await apiSend("POST", `${PATH}/${id}/resume`, {}, Ok, await apiAuth());
  if (!res.ok) return { error: errorMessage(res.error) };
  return done("Company resumed");
}
