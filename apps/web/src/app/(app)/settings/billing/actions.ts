"use server";
// Billing (A204). The API checks again that the caller is their company's Owner. Payment
// happens on Stripe's own pages: these only ask the API for the page to open.
import { BillingRedirect, Ok, PaidPlan } from "@ulixops/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/action-form";
import { apiSend } from "@/lib/api";
import { apiAuth } from "@/lib/auth";
import { setFlash } from "@/lib/flash";
import { errorMessage } from "@/lib/messages";

function plan(form: FormData) {
  return PaidPlan.safeParse(form.get("plan"));
}

export async function checkoutAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const chosen = plan(form);
  if (!chosen.success) return { error: "Choose a plan." };
  const res = await apiSend(
    "POST",
    "/billing/checkout",
    { plan: chosen.data },
    BillingRedirect,
    await apiAuth(),
    { timeoutMs: 40_000 },
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  redirect(res.data.url);
}

export async function changePlanAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const chosen = plan(form);
  if (!chosen.success) return { error: "Choose a plan." };
  const res = await apiSend("POST", "/billing/plan", { plan: chosen.data }, Ok, await apiAuth(), {
    timeoutMs: 40_000,
  });
  if (!res.ok) return { error: errorMessage(res.error) };
  await setFlash("Plan change sent to Stripe. The new plan shows here in a moment.");
  revalidatePath("/settings/billing");
  return {};
}

export async function portalAction(_prev: ActionState): Promise<ActionState> {
  const res = await apiSend("POST", "/billing/portal", {}, BillingRedirect, await apiAuth(), {
    timeoutMs: 40_000,
  });
  if (!res.ok) return { error: errorMessage(res.error) };
  redirect(res.data.url);
}
