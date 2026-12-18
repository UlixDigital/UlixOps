// Spec screen 5, Cloudflare tab (A218): the Cloudflare zone that holds this site's domain, with
// its status, traffic metrics and security posture. Read-only.
import { SiteCloudflareView } from "@ulixops/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { CloudflareInsights } from "@/components/cloudflare-insights";
import { ComingSoon } from "@/components/coming-soon";
import { PlanTag } from "@/components/plan-tag";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { loadSite } from "@/lib/site";
import { zoneStatusBadge } from "@/app/(app)/dns/zone-status";

export const metadata: Metadata = { title: "Cloudflare · UlixOps" };

export default async function SiteCloudflarePage({ params }: { params: Promise<{ id: string }> }) {
  const { org } = await requireSession();
  if (!org.isPlatform) return <ComingSoon what="Cloudflare" />;
  const site = await loadSite((await params).id);
  const res = await apiGet(`/dns/site/${site.id}`, SiteCloudflareView, await apiAuth());
  if (!res.ok)
    return (
      <Notice tone="error">Cloudflare details couldn&apos;t be loaded. Refresh the page.</Notice>
    );
  const { zone, tokenSet } = res.data;
  if (!zone)
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">No Cloudflare zone found for this site</CardTitle>
          <CardDescription>
            {tokenSet
              ? "None of the Cloudflare domains the token can see matches this site's production domain. It may use another DNS provider, or sit in a Cloudflare account that hasn't been shared with the Ulix Digital user."
              : "No Cloudflare API token is set yet, so no domain can be matched."}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm">
          <Link href="/dns" className={buttonVariants({ variant: "outline", size: "sm" })}>
            {tokenSet ? "See all Cloudflare domains" : "Open Cloudflare"}
          </Link>
        </CardContent>
      </Card>
    );
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium break-all">{zone.name}</span>
          {zoneStatusBadge({ ...zone, removed: false })}
          <PlanTag plan={zone.plan} />
        </p>
        <Link
          href={`/dns/${zone.id}`}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          DNS records, history and cache purge
        </Link>
      </div>
      <CloudflareInsights zoneId={zone.id} />
    </div>
  );
}
