"use server";

import { VisualCheckSettings, VisualSiteConfig } from "@ulixops/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { apiSend } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";

const Ok = z.object({}).passthrough();
const Started = z.object({ checkId: z.string() });

export async function saveVisualSettingsAction(
  raw: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireSession();
  const parsed = VisualCheckSettings.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Invalid settings" };
  const res = await apiSend(
    "PUT",
    "/visual-checks/settings",
    parsed.data,
    VisualCheckSettings,
    await apiAuth(),
  );
  if (!res.ok) return { ok: false, error: "Could not save settings" };
  revalidatePath("/monitoring/visual");
  return { ok: true };
}

export async function runVisualCheckAction(
  siteId: string,
  kind: "PRODUCTION" | "STAGING",
): Promise<{ ok: true; checkId: string } | { ok: false; error: string }> {
  await requireSession();
  const res = await apiSend(
    "POST",
    `/sites/${siteId}/environments/${kind.toLowerCase()}/visual-check`,
    {},
    Started,
    await apiAuth(),
    { timeoutMs: 60_000 },
  );
  if (!res.ok) return { ok: false, error: "Visual check could not be started" };
  revalidatePath("/monitoring/visual");
  revalidatePath(`/sites/${siteId}/visual`);
  return { ok: true, checkId: res.data.checkId };
}

const Accepted = z.object({ status: z.string(), accepted: z.string() });

/** Make a changed page's new look its baseline (audited by the API). */
export async function acceptVisualBaselineAction(
  checkId: string,
  slug: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireSession();
  if (!/^[a-z0-9]{1,64}$/i.test(checkId) || !/^[A-Za-z0-9._-]{1,80}$/.test(slug))
    return { ok: false, error: "Invalid page" };
  const res = await apiSend(
    "POST",
    `/visual-checks/${checkId}/pages/${slug}/accept`,
    {},
    Accepted,
    await apiAuth(),
  );
  if (!res.ok) return { ok: false, error: "Could not accept this change" };
  revalidatePath(`/monitoring/visual/${checkId}`);
  revalidatePath("/monitoring/visual");
  return { ok: true };
}

export async function saveVisualSiteConfigAction(
  siteId: string,
  kind: "PRODUCTION" | "STAGING",
  raw: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireSession();
  const parsed = VisualSiteConfig.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Check the page limit and the path rules" };
  const res = await apiSend(
    "PUT",
    `/sites/${siteId}/environments/${kind.toLowerCase()}/visual-config`,
    parsed.data,
    Ok,
    await apiAuth(),
  );
  if (!res.ok) return { ok: false, error: "Could not save the page rules" };
  revalidatePath(`/sites/${siteId}/visual`);
  return { ok: true };
}
