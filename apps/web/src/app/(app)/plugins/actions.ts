"use server";
// Plugin registry uploads (screen 7). The API checks and stores everything. The ZIP itself goes
// through /api/plugins/upload (A141); this action only saves the checked upload with its changelog.
import {
  CreatePluginVersionResponse,
  DeletePluginsResponse,
  DeletePluginVersionsResponse,
} from "@ulixops/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/action-form";
import { apiSend } from "@/lib/api";
import { apiAuth } from "@/lib/auth";
import { setFlash } from "@/lib/flash";
import { errorMessage } from "@/lib/messages";

export async function savePluginVersionAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const changelog = String(form.get("changelog") ?? "").trim();
  if (!changelog) return { error: "Describe what changed in this version." };
  if (changelog.length > 5000) return { error: "Keep the changelog under 5,000 characters." };
  const res = await apiSend(
    "POST",
    "/plugins/versions",
    {
      uploadId: String(form.get("uploadId") ?? ""),
      changelog,
      dbChanging: form.get("dbChanging") === "on",
    },
    CreatePluginVersionResponse,
    await apiAuth(),
    { timeoutMs: 30_000 },
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  await setFlash(`${res.data.slug} ${res.data.version} added to the registry`);
  revalidatePath("/plugins");
  redirect(`/plugins/${res.data.slug}`);
}

/** Super Admin: delete whole registry plugins (A188). */
export async function deletePluginsAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const slugs = form
    .getAll("slugs")
    .map((v) => String(v))
    .filter(Boolean);
  if (slugs.length === 0) return { error: "Select at least one plugin." };
  const res = await apiSend(
    "POST",
    "/plugins/delete",
    { slugs },
    DeletePluginsResponse,
    await apiAuth(),
    { timeoutMs: 60_000 },
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  await setFlash(
    `Removed ${res.data.deletedPlugins} plugin${res.data.deletedPlugins === 1 ? "" : "s"} (${res.data.deletedVersions} version${res.data.deletedVersions === 1 ? "" : "s"}; ${res.data.deletedDeployments} deployment record${res.data.deletedDeployments === 1 ? "" : "s"}). Sites are unchanged.`,
  );
  revalidatePath("/plugins");
  revalidatePath("/deployments");
  return {};
}

/** Super Admin: delete selected versions of one registry plugin (A188). */
export async function deletePluginVersionsAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const slug = String(form.get("slug") ?? "").trim();
  const versions = form
    .getAll("versions")
    .map((v) => String(v))
    .filter(Boolean);
  if (!slug) return { error: "Missing plugin." };
  if (versions.length === 0) return { error: "Select at least one version." };
  const res = await apiSend(
    "POST",
    `/plugins/${encodeURIComponent(slug)}/versions/delete`,
    { versions },
    DeletePluginVersionsResponse,
    await apiAuth(),
    { timeoutMs: 60_000 },
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  await setFlash(
    res.data.pluginRemoved
      ? `Removed ${slug} from the registry (${res.data.deletedVersions} version${res.data.deletedVersions === 1 ? "" : "s"}). Sites are unchanged.`
      : `Removed ${res.data.deletedVersions} version${res.data.deletedVersions === 1 ? "" : "s"} of ${slug} (${res.data.deletedDeployments} deployment record${res.data.deletedDeployments === 1 ? "" : "s"}). Sites are unchanged.`,
  );
  revalidatePath("/plugins");
  revalidatePath(`/plugins/${slug}`);
  revalidatePath("/deployments");
  if (res.data.pluginRemoved) redirect("/plugins");
  return {};
}
