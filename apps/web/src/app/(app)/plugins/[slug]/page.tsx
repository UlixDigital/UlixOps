// Spec screen 8: a plugin's version history and which version each site runs. "Update outdated
// sites" opens the deploy wizard with the outdated production sites picked.
import { PluginDetail, canUser } from "@ulixops/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { NoAccess } from "@/components/no-access";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { SitesTable } from "./sites-table";
import { STATUS } from "./status";
import { VersionsList } from "./versions-list";
import { BackLink } from "@/components/back-link";

export const metadata: Metadata = { title: "Plugin · UlixOps" };

export default async function PluginPage({ params }: { params: Promise<{ slug: string }> }) {
  const { user } = await requireSession();
  if (!canUser(user, "plugins.view"))
    return <NoAccess role={user.role} what="the plugin registry" />;
  const { slug } = await params;
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug)) notFound();
  const res = await apiGet(`/plugins/${slug}`, PluginDetail, await apiAuth());
  if (!res.ok) notFound();
  const plugin = res.data;
  const counts = plugin.production;
  const canDelete = canUser(user, "plugins.delete");
  const inUse = new Map<string, number>();
  for (const row of plugin.sites)
    if (row.installedVersion)
      inUse.set(row.installedVersion, (inUse.get(row.installedVersion) ?? 0) + 1);

  return (
    <div className="grid gap-4">
      <BackLink href="/plugins">Plugins</BackLink>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold tracking-tight">{plugin.name}</h1>
          <p className="text-sm text-muted-foreground">
            <span className="font-mono">{plugin.slug}</span> · latest{" "}
            <span className="font-mono">{plugin.latestVersion ?? "—"}</span> · {plugin.versionCount}{" "}
            version{plugin.versionCount === 1 ? "" : "s"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canUser(user, "plugins.upload") && (
            <Link href="/plugins/upload" className={buttonVariants({ variant: "outline" })}>
              Upload new version
            </Link>
          )}
          {(canUser(user, "deploy.single") || canUser(user, "deploy.bulk.request")) &&
            plugin.latestVersion &&
            counts.outdated > 0 && (
              <Link
                href={`/deployments/new?plugin=${encodeURIComponent(plugin.slug)}&version=${encodeURIComponent(plugin.latestVersion)}&outdated=1`}
                className={buttonVariants()}
              >
                Update outdated sites
              </Link>
            )}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Sites</CardTitle>
          <CardDescription>
            Production: {counts.latest} on the latest version, {counts.outdated} outdated
            {counts.newer > 0 && `, ${counts.newer} newer than the registry`}, {counts.notInstalled}{" "}
            without it, {counts.unknown} not read yet. Read from each environment&apos;s last
            inventory; refresh a site&apos;s inventory to update it.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {inUse.size > 0 && (
            <p className="flex flex-wrap items-center gap-1.5 text-sm">
              <span className="text-muted-foreground">Versions in use:</span>
              {[...inUse.entries()].map(([version, n]) => (
                <span
                  key={version}
                  className={cn(
                    "rounded-md px-1.5 py-0.5 font-mono text-xs",
                    version === plugin.latestVersion ? STATUS.latest.tone : "bg-muted",
                  )}
                >
                  {version} × {n}
                </span>
              ))}
            </p>
          )}
          <SitesTable rows={plugin.sites} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Version history</CardTitle>
          <CardDescription>
            Highest version first. Checksums are SHA-256 of the uploaded ZIP
            {canDelete ? "; Super Admins can delete selected versions." : "."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <VersionsList
            slug={plugin.slug}
            versions={plugin.versions}
            latestVersion={plugin.latestVersion}
            canDelete={canDelete}
          />
        </CardContent>
      </Card>
    </div>
  );
}
