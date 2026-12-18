import "server-only";
import { type EnvironmentView, type EnvKind, SiteView } from "@ulixops/shared";
import { notFound } from "next/navigation";
import { cache } from "react";
import { apiGet } from "@/lib/api";
import { apiAuth } from "@/lib/auth";

/** One site per request, shared by the site layout and its tabs. */
export const loadSite = cache(async (id: string): Promise<SiteView> => {
  if (!/^[a-z0-9]{1,64}$/.test(id)) notFound();
  const res = await apiGet(`/sites/${id}`, SiteView, await apiAuth());
  if (!res.ok) {
    // Only a real "no such site" is a 404. A timeout or API error must not look like a deleted
    // site: let the error screen offer a retry instead (A225).
    if (res.error === "not_found" || res.error === "forbidden") notFound();
    throw new Error("The site could not be loaded");
  }
  return res.data;
});

/** The environment a tab shows: `?env=staging` when the site has one, otherwise production. */
export function pickEnvironment(
  site: SiteView,
  env: string | string[] | undefined,
): EnvironmentView {
  const wanted: EnvKind = env === "staging" ? "STAGING" : "PRODUCTION";
  const found =
    site.environments.find((e) => e.kind === wanted) ??
    site.environments.find((e) => e.kind === "PRODUCTION");
  if (!found) notFound();
  return found;
}
